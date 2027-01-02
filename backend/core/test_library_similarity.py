"""Stage 3 tests: local offline dedup, multi-source handwritten evidence archiving, and variant groups."""

from __future__ import annotations

import json
import tempfile
import uuid
from pathlib import Path

from django.db import connection
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from PIL import Image

from . import library, library_similarity
from .models import LibraryTag, LibraryTagAssignment, Paper, PublishedQuestion, Question


def _create_ready_paper_with_page(data_root: Path, filename: str = "周测卷.pdf") -> Paper:
    paper = Paper.objects.create(
        filename=filename, status=Paper.Status.READY, pages=[{"page_idx": 0, "width": 1000, "height": 1400}]
    )
    pages_dir = data_root / str(paper.pk) / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (800, 1120), (255, 255, 255))
    # Draw dark strokes simulating student handwriting so image is non-trivial.
    for x in range(120, 420):
        img.putpixel((x, 220), (20, 40, 180))
    img.save(pages_dir / "page_0.png", format="PNG")
    return paper


def _approve_and_publish(q: Question) -> tuple[PublishedQuestion, bool]:
    library.approve(q, now=timezone.now(), source="human")
    q.save()
    return library.publish(q, queue_enrichment=False)


def _create_published_question(
    paper: Paper,
    *,
    number: int = 1,
    stem: str = "",
    options: dict[str, str] | None = None,
    question_type: str = "free_response",
    answer: str = "",
) -> PublishedQuestion:
    q = Question.objects.create(
        paper=paper,
        number=number,
        question_type=question_type,
        body_mode="text",
        stem=stem,
        options=options or {},
        answer=answer,
        regions=[{"page_idx": 0, "bbox": [50, 80, 920, 320]}],
        regions_auto=[{"page_idx": 0, "bbox": [50, 80, 920, 320]}],
        figure_review={"status": "ok"},
        state=Question.State.GREEN,
    )
    pub, _created = _approve_and_publish(q)
    return pub


class LibrarySimilarityTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_root = Path(self._tmp.name)
        self._override = override_settings(DATA_ROOT=self.data_root)
        self._override.enable()
        library_similarity.bump_similarity_revision()

    def tearDown(self) -> None:
        library_similarity.bump_similarity_revision()
        self._override.disable()
        self._tmp.cleanup()

    def test_warm_index_skips_bodies_and_detects_library_changes(self) -> None:
        paper = _create_ready_paper_with_page(self.data_root)
        pub = _create_published_question(paper, stem="这是一道虚构的相似题测试题")
        docs, _ = library_similarity._indexed_library()
        with CaptureQueriesContext(connection) as queries:
            warm_docs, _ = library_similarity._indexed_library()
        self.assertIs(warm_docs, docs)
        self.assertEqual(len(queries), 1)
        self.assertNotIn('"content"', queries[0]["sql"])
        self.assertNotIn('"core_publishedquestion"."extras" AS', queries[0]["sql"])

        row = PublishedQuestion.objects.filter(pk=pub.pk)
        row.update(extras={"solution_id": "synthetic", "tags": ["示例"]}, tags_text="|示例|")
        with CaptureQueriesContext(connection) as inc_queries:
            updated, _ = library_similarity._indexed_library()
        self.assertEqual(len(inc_queries), 2)
        self.assertTrue(updated[str(pub.pk)].has_answer)
        self.assertEqual(updated[str(pub.pk)].tags, ["示例"])
        row.update(status=PublishedQuestion.Status.WITHDRAWN)
        with CaptureQueriesContext(connection) as withdraw_queries:
            after_withdraw, _ = library_similarity._indexed_library()
        self.assertEqual(len(withdraw_queries), 1)
        self.assertNotIn(str(pub.pk), after_withdraw)
        with self.assertNumQueries(0):
            image_card = Question(paper=paper, body_mode="source_image", stem="")
            self.assertEqual(library_similarity.find_matches_for_paper(paper, [image_card]), {})

    def test_exact_duplicate_beyond_fuzzy_shortlist_and_dismissal(self) -> None:
        paper = Paper.objects.create(filename="模板.pdf")

        def stem(n):
            return f"求边长为{n}厘米的正方形的面积。"

        pubs = PublishedQuestion.objects.bulk_create(
            [
                PublishedQuestion(
                    id=uuid.UUID(int=n << 96),
                    paper=paper,
                    number=n,
                    version=1,
                    content={"stem": stem(n)},
                    content_hash=library.content_hash({"stem": stem(n)}),
                )
                for n in range(1, 66)
            ]
        )
        q = Question.objects.create(paper=paper, number=99, stem=stem(65))
        matches = library_similarity.find_matches_for_paper(paper, [q])[q.pk]
        self.assertEqual((matches[0]["kind"], matches[0]["publication_id"]), ("duplicate", str(pubs[-1].pk)))
        self.assertEqual(matches[1]["kind"], "variant")
        q.read_a = {"dismissed_similarity_ids": [str(pubs[-1].pk)]}
        self.assertTrue(
            all(m["kind"] == "variant" for m in library_similarity.find_matches_for_paper(paper, [q])[q.pk])
        )

    def test_exact_matches_fill_review_slots_after_excluding_own_and_dismissed(self) -> None:
        paper = Paper.objects.create(filename="重复题.pdf")
        stem = "计算一个半径为五厘米的圆的面积。"
        q = Question.objects.create(paper=paper, number=1, stem=stem)
        pubs = PublishedQuestion.objects.bulk_create(
            [
                PublishedQuestion(
                    id=uuid.UUID(int=n << 96),
                    question=q if n == 1 else None,
                    paper=paper,
                    number=n,
                    version=1,
                    content={"stem": stem},
                    content_hash=library.content_hash({"stem": stem}),
                )
                for n in range(1, 7)
            ]
        )
        q.read_a = {"dismissed_similarity_ids": [str(pubs[1].pk)]}
        matches = library_similarity.find_matches_for_paper(paper, [q])[q.pk]
        self.assertEqual([m["publication_id"] for m in matches], [str(p.pk) for p in pubs[2:5]])

    def test_full_scan_groups_exact_copies_beyond_shortlist_with_one_sided_dismissals(self) -> None:
        paper = Paper.objects.create(filename="全库查重.pdf")
        stem = "求边长为十五厘米的正方形的面积。"
        ids = [uuid.uuid4() for _ in range(70)]
        # Two isolated copies have dismissed every peer. The last eligible copy has an answer.
        pubs = []
        for i, pid in enumerate(ids):
            content = {"stem": stem, "answer": "225" if i == 69 else ""}
            extras = {"dismissed_similarity_ids": [str(peer) for peer in ids if peer != pid]} if i < 2 else {}
            pubs.append(
                PublishedQuestion(
                    id=pid,
                    paper=paper,
                    number=i + 1,
                    version=1,
                    content=content,
                    content_hash=library.content_hash(content),
                    extras=extras,
                )
            )
        PublishedQuestion.objects.bulk_create(pubs)
        groups = library_similarity.scan_library_clusters()["duplicate_groups"]
        self.assertEqual(len(groups), 1)
        self.assertEqual({m["publication_id"] for m in groups[0]["items"]}, set(map(str, ids[2:])))
        self.assertEqual(groups[0]["keep_suggested_id"], str(ids[-1]))
        self.assertEqual(groups[0]["score"], 1.0)

    def test_exact_copies_do_not_crowd_out_near_duplicates_or_asymmetric_pairs(self) -> None:
        paper = Paper.objects.create(filename="防挤占.pdf")
        base_stem = "已知正实数 $x,y$ 满足 $x+2y=6$，求 $\\dfrac{1}{x}+\\dfrac{2}{y}$ 的最小值。"
        near_stem = "已知正实数 $x,y$ 满足 $x+2y=6$，求 $\\dfrac{1}{x}+\\dfrac{2}{y}$ 的最小值是多少？"
        var_stem = "已知正实数 $x,y$ 满足 $x+3y=12$，求 $\\dfrac{1}{x}+\\dfrac{3}{y}$ 的最小值。"

        # 60 exact copies should only occupy 1 skeleton slot in the trigram index.
        copies = [
            PublishedQuestion(
                id=uuid.UUID(int=n << 96),
                paper=paper,
                number=n,
                version=1,
                content={"stem": base_stem},
                content_hash=library.content_hash({"stem": base_stem}),
            )
            for n in range(1, 61)
        ]
        near_pub = PublishedQuestion(
            id=uuid.UUID(int=999 << 96),
            paper=paper,
            number=61,
            version=1,
            content={"stem": near_stem, "answer": "3/2"},
            content_hash=library.content_hash({"stem": near_stem, "answer": "3/2"}),
        )
        var_pub = PublishedQuestion(
            id=uuid.UUID(int=1000 << 96),
            paper=paper,
            number=62,
            version=1,
            content={"stem": var_stem},
            content_hash=library.content_hash({"stem": var_stem}),
        )
        PublishedQuestion.objects.bulk_create([*copies, near_pub, var_pub])

        # Review card matching var_pub (variant of the 60 copies, near-duplicate of var_pub)
        # must still find var_pub at rank 0 instead of being crowded out by the 60 copies.
        q_var = Question.objects.create(
            paper=paper,
            number=101,
            stem="已知正实数 $x,y$ 满足 $x+3y=12$，求 $\\dfrac{1}{x}+\\dfrac{3}{y}$ 的最小值是多少？",
        )
        var_matches = library_similarity.find_matches_for_paper(paper, [q_var])[q_var.pk]
        self.assertEqual(var_matches[0]["publication_id"], str(var_pub.pk))
        self.assertEqual(var_matches[0]["kind"], "duplicate")

        q_near_extra = Question.objects.create(
            paper=paper,
            number=102,
            stem="已知正实数 $x,y$ 满足 $x+2y=6$，求 $\\dfrac{1}{x}+\\dfrac{2}{y}$ 的最小值是多少？请写出过程。",
        )
        near_matches = library_similarity.find_matches_for_paper(paper, [q_near_extra])[q_near_extra.pk]
        self.assertEqual(near_matches[0]["publication_id"], str(near_pub.pk))
        self.assertEqual(near_matches[0]["kind"], "duplicate")

        # Asymmetric shortlist in full scan: 45 filler skeletons share P+S (58 trigrams)
        # with asym_a while asym_b only shares S+T (53 trigrams) with asym_a, so asym_b falls
        # outside asym_a's top-40 shortlist; meanwhile asym_a shares 53 trigrams with asym_b
        # (#1, ahead of every filler's 33 trigrams). Add 110 distinct unrelated skeletons so
        # P+S trigrams stay below max_df (total // 3), and give each filler unique text so
        # fillers don't flood variant_suggestions[:80].
        p_part = "甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥乾坤震"  # 25 chars
        s_part = "在平面直角坐标系中已知椭圆的左右焦点与短轴端点构成等边三角形且离心率为定值"  # 37 chars
        t_part = "求动点轨迹方程与弦长最值"  # 12 chars
        # 2*49/(74+49) = 0.7967 >= 0.78; P+S=62 (60 hits > 47 hits for S+T)
        asym_a_stem = p_part + s_part + t_part
        asym_b_stem = s_part + t_part
        vocab = "天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光"
        filler = []
        for i in range(45):
            # Unique 90-char tail using distinct strides so fillers neither match asym_a nor each other.
            tail = "".join(vocab[(i * 7 + j * (i + 1) + j) % len(vocab)] + str((i * 13 + j) % 97) for j in range(45))
            filler_stem = f"{p_part}{s_part}{tail}"
            filler.append(
                PublishedQuestion(
                    id=uuid.UUID(int=(10_000 + i) << 96),
                    paper=paper,
                    number=200 + i,
                    version=1,
                    content={"stem": filler_stem},
                    content_hash=library.content_hash({"stem": filler_stem}),
                )
            )
        unrelated = []
        for i in range(110):
            u_stem = "无关题干" + "".join(
                vocab[(i * 11 + j * (i + 3)) % len(vocab)] + vocab[(i * 5 + j * 3 + 1) % len(vocab)] for j in range(18)
            )
            unrelated.append(
                PublishedQuestion(
                    id=uuid.UUID(int=(20_000 + i) << 96),
                    paper=paper,
                    number=400 + i,
                    version=1,
                    content={"stem": u_stem},
                    content_hash=library.content_hash({"stem": u_stem}),
                )
            )
        asym_a = PublishedQuestion(
            id=uuid.UUID(int=1 << 90),  # sorts BEFORE all filler & asym_b
            paper=paper,
            number=300,
            version=1,
            content={"stem": asym_a_stem},
            content_hash=library.content_hash({"stem": asym_a_stem}),
        )
        asym_b = PublishedQuestion(
            id=uuid.UUID(int=999_999 << 96),  # sorts AFTER all filler & asym_a
            paper=paper,
            number=301,
            version=1,
            content={"stem": asym_b_stem},
            content_hash=library.content_hash({"stem": asym_b_stem}),
        )
        PublishedQuestion.objects.bulk_create([*filler, *unrelated, asym_a, asym_b])
        with CaptureQueriesContext(connection) as scan_queries:
            scan = library_similarity.scan_library_clusters()
        self.assertNotIn('"core_publishedquestion"."extras" AS', scan_queries[-1]["sql"])
        self.assertTrue(
            any(
                g["score"] == 1.0
                and str(near_pub.pk) in {it["publication_id"] for it in g["items"]}
                and len(g["items"]) == 61
                for g in scan["duplicate_groups"]
            )
        )
        self.assertTrue(
            any(
                {str(asym_a.pk), str(asym_b.pk)} == {pair["a"]["publication_id"], pair["b"]["publication_id"]}
                for pair in scan["variant_suggestions"]
            )
        )

    def test_large_same_skeleton_template_caps_variants_and_keeps_duplicates(self) -> None:
        paper = Paper.objects.create(filename="口算模板.pdf")
        pubs = [
            PublishedQuestion(
                id=uuid.UUID(int=n << 96),
                paper=paper,
                number=n,
                version=1,
                content={"stem": f"计算正方形边长为{n}时的周长与面积之和是多少？"},
                content_hash=library.content_hash({"stem": f"计算正方形边长为{n}时的周长与面积之和是多少？"}),
            )
            for n in range(1, 95)
        ]
        # Add a swapped-number same-multiset duplicate candidate using the exact same skeleton (90 vs 09? no, 12 vs 21).
        dup_a = PublishedQuestion(
            id=uuid.UUID(int=200 << 96),
            paper=paper,
            number=200,
            version=1,
            content={"stem": "计算边长为12厘米和34厘米的长方形周长与面积之和。"},
            content_hash=library.content_hash({"stem": "计算边长为12厘米和34厘米的长方形周长与面积之和。"}),
        )
        dup_b = PublishedQuestion(
            id=uuid.UUID(int=201 << 96),
            paper=paper,
            number=201,
            version=1,
            content={"stem": "计算边长为12厘米和34厘米的长方形周长与面积之和！"},
            content_hash=library.content_hash({"stem": "计算边长为12厘米和34厘米的长方形周长与面积之和！"}),
        )
        PublishedQuestion.objects.bulk_create([*pubs, dup_a, dup_b])
        scan = library_similarity.scan_library_clusters()
        self.assertEqual(len(scan["variant_suggestions"]), 80)
        self.assertEqual(len(scan["duplicate_groups"]), 1)
        self.assertEqual(
            {item["publication_id"] for item in scan["duplicate_groups"][0]["items"]}, {str(dup_a.pk), str(dup_b.pk)}
        )

    def test_offline_duplicate_variant_classification_and_source_image_skip(self) -> None:
        paper_lib = _create_ready_paper_with_page(self.data_root, "期中真题.pdf")
        pub_base = _create_published_question(
            paper_lib,
            number=1,
            stem=r"设函数 $f(x)=\dfrac{1}{2}x^2-2ax+3$，若对任意 $x\in[1,4]$ 都有 $f(x)\leqslant 0$，求 $a$。",
            answer=r"$a \ge 2$",
        )

        paper_in = _create_ready_paper_with_page(self.data_root, "学生手写错题.pdf")
        q_dup = Question.objects.create(
            paper=paper_in,
            number=5,
            question_type="free_response",
            body_mode="text",
            stem=r"（2025·海淀期中）设函数$f(x)=\frac{1}{2}x^2-2ax+3$,若对任意$x\in[1,4]$都有$f(x)\le 0$,求$a$.",
            regions=[{"page_idx": 0, "bbox": [40, 120, 900, 340]}],
            figure_review={"status": "ok"},
            state=Question.State.GREEN,
        )
        q_var = Question.objects.create(
            paper=paper_in,
            number=6,
            question_type="free_response",
            body_mode="text",
            stem=r"设函数 $f(x)=\dfrac{1}{3}x^2-5ax+7$，若对任意 $x\in[2,6]$ 都有 $f(x)\leqslant 0$，求 $a$。",
            regions=[{"page_idx": 0, "bbox": [40, 360, 900, 560]}],
            figure_review={"status": "ok"},
            state=Question.State.GREEN,
        )
        q_img = Question.objects.create(
            paper=paper_in,
            number=7,
            question_type="unknown",
            body_mode="source_image",
            stem="",
            regions=[{"page_idx": 0, "bbox": [40, 580, 900, 760]}],
            state=Question.State.GREEN,
        )

        matches = library_similarity.find_matches_for_paper(paper_in)
        self.assertEqual(matches[q_dup.pk][0]["publication_id"], str(pub_base.pk))
        self.assertEqual(matches[q_dup.pk][0]["kind"], "duplicate")
        self.assertGreaterEqual(matches[q_dup.pk][0]["score"], 0.99)

        self.assertEqual(matches[q_var.pk][0]["publication_id"], str(pub_base.pk))
        self.assertEqual(matches[q_var.pk][0]["kind"], "variant")

        # Pure source_image without OCR text must never match or invoke OCR/AI.
        self.assertNotIn(q_img.pk, matches)

    def test_review_merge_archives_handwritten_crop_and_preserves_through_edits(self) -> None:
        paper_lib = _create_ready_paper_with_page(self.data_root, "空白原卷.pdf")
        pub = _create_published_question(paper_lib, number=1, stem="已知集合 $A=\\{1,2,3\\}$，求子集个数。", answer="8")

        paper_hw = _create_ready_paper_with_page(self.data_root, "李四错题拍照.pdf")
        q_hw = Question.objects.create(
            paper=paper_hw,
            number=2,
            question_type="free_response",
            body_mode="text",
            stem="已知集合 $A=\\{1,2,3\\}$，求子集个数。",
            regions=[{"page_idx": 0, "bbox": [40, 100, 900, 340]}],
            figure_review={"status": "ok"},
            state=Question.State.GREEN,
        )

        # GET /api/papers/<id> should include similarity_matches
        detail_res = self.client.get(f"/api/papers/{paper_hw.pk}")
        self.assertEqual(detail_res.status_code, 200)
        q_payload = detail_res.json()["questions"][0]
        self.assertEqual(q_payload["similarity_matches"][0]["publication_id"], str(pub.pk))

        merge_res = self.client.post(
            f"/api/questions/{q_hw.pk}/merge-duplicate",
            data=json.dumps({"target_publication_id": str(pub.pk)}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(merge_res.status_code, 200, merge_res.content)
        body = merge_res.json()
        self.assertEqual(PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).count(), 1)
        ev = body["evidence"]
        self.assertTrue(ev["crop_file"].startswith("evidence-"))
        crop_path = self.data_root / "library" / str(pub.pk) / ev["crop_file"]
        self.assertTrue(crop_path.is_file())

        # Evidence crop route returns HTTP 200 PNG
        img_res = self.client.get(ev["crop_url"])
        self.assertEqual(img_res.status_code, 200)
        self.assertEqual(img_res["Content-Type"], "image/png")
        self.assertGreater(len(b"".join(img_res.streaming_content)), 20)
        img_res.close()

        # save_extras and republish (carried_extras) both keep evidence_sources intact
        pub.refresh_from_db()
        library.save_extras(pub, {"custom_note": "kept"})
        pub.refresh_from_db()
        self.assertEqual(len(pub.extras.get("evidence_sources") or []), 1)

        orig_q = pub.question
        assert orig_q is not None
        orig_q.stem = "已知集合 $A=\\{1,2,3\\}$，求非空真子集与全部子集个数。"
        orig_q.edited = True
        orig_q.content_revision += 1
        new_pub, created = _approve_and_publish(orig_q)
        self.assertTrue(created)
        carried_evs = new_pub.extras.get("evidence_sources") or []
        self.assertEqual(len(carried_evs), 1)
        new_crop = self.data_root / "library" / str(new_pub.pk) / carried_evs[0]["crop_file"]
        self.assertTrue(new_crop.is_file())

        # Undo merge restores q_hw back to active review cards cleanly
        restore_res = self.client.post(
            f"/api/papers/{paper_hw.pk}/question-trash/{body['undo_batch_id']}/restore",
            data=json.dumps({}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(restore_res.status_code, 200)
        self.assertEqual(Question.objects.filter(pk=q_hw.pk).count(), 1)

    def test_review_preference_and_eagle_dedup_variants(self) -> None:
        paper1 = _create_ready_paper_with_page(self.data_root, "一模.pdf")
        pub1 = _create_published_question(
            paper1, number=1, stem="若函数 $f(x)=x^2-2mx+3$ 在 $[1,4]$ 上单调递增，求 $m$ 的取值范围。"
        )

        # Duplicate published card with a formal tag to merge inside /eagle
        paper_dup = _create_ready_paper_with_page(self.data_root, "二模错题.pdf")
        pub_dup = _create_published_question(
            paper_dup,
            number=3,
            stem="（2026·模拟）若函数 $f(x)=x^2-2mx+3$ 在 $[1,4]$ 上单调递增,求 $m$ 的取值范围。",
            answer="$(-\\infty, 1]$",
        )
        tag = LibraryTag.objects.create(name="二次函数单调性", kind=LibraryTag.Kind.KNOWLEDGE)
        LibraryTagAssignment.objects.create(publication=pub_dup, tag=tag, needs_review=False)

        scan_res = self.client.get("/api/library/dedup/scan")
        self.assertEqual(scan_res.status_code, 200)
        scan = scan_res.json()
        self.assertTrue(any(len(g["items"]) >= 2 for g in scan["duplicate_groups"]))

        merge_res = self.client.post(
            "/api/library/dedup/merge",
            data=json.dumps({"keep_id": str(pub1.pk), "merge_ids": [str(pub_dup.pk)]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(merge_res.status_code, 200)
        pub_dup.refresh_from_db()
        pub1.refresh_from_db()
        self.assertEqual(pub_dup.status, PublishedQuestion.Status.WITHDRAWN)
        self.assertEqual(len(pub1.extras.get("evidence_sources") or []), 1)
        self.assertIn("二次函数单调性", library.tags_of(pub1.extras))
        self.assertEqual(pub1.content.get("answer"), "$(-\\infty, 1]$")

        # Detach evidence removes tab & PNG cleanly
        ev_id = pub1.extras["evidence_sources"][0]["id"]
        ev_file = pub1.extras["evidence_sources"][0]["crop_file"]
        del_res = self.client.delete(f"/api/library/{pub1.pk}/evidence/{ev_id}", HTTP_X_QB_REQUEST="1")
        self.assertEqual(del_res.status_code, 200)
        self.assertFalse((self.data_root / "library" / str(pub1.pk) / ev_file).exists())

        # Review card marks similarity-preference = bind_variant -> auto-binds on publish
        paper_var = _create_ready_paper_with_page(self.data_root, "变式练习.pdf")
        q_var = Question.objects.create(
            paper=paper_var,
            number=1,
            question_type="free_response",
            body_mode="text",
            stem="若函数 $f(x)=x^2-6mx+9$ 在 $[2,5]$ 上单调递增，求 $m$ 的取值范围。",
            regions=[{"page_idx": 0, "bbox": [40, 100, 900, 320]}],
            figure_review={"status": "ok"},
            state=Question.State.GREEN,
        )
        pref_res = self.client.post(
            f"/api/questions/{q_var.pk}/similarity-preference",
            data=json.dumps({"target_publication_id": str(pub1.pk), "mode": "bind_variant"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(pref_res.status_code, 200)
        q_var.refresh_from_db()
        pub_var, _ = _approve_and_publish(q_var)

        list_res = self.client.get("/api/library?limit=20&slim=1")
        self.assertEqual(list_res.status_code, 200)
        by_id = {item["id"]: item for item in list_res.json()["items"]}
        self.assertIsNotNone(by_id[str(pub1.pk)]["variant_group_id"])
        self.assertEqual(by_id[str(pub1.pk)]["variant_group_id"], by_id[str(pub_var.pk)]["variant_group_id"])
        self.assertEqual(by_id[str(pub1.pk)]["variant_peers"][0]["id"], str(pub_var.pk))

        # Unbind cleans singleton group cleanly
        unbind_res = self.client.post(
            "/api/library/variants/unbind",
            data=json.dumps({"publication_id": str(pub_var.pk)}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(unbind_res.status_code, 200)
        pub1.refresh_from_db()
        pub_var.refresh_from_db()
        self.assertNotIn("variant_group_id", pub1.extras or {})
        self.assertNotIn("variant_group_id", pub_var.extras or {})

    def test_latex_unicode_prefixes_and_number_boundaries(self) -> None:
        stem_a = r"（多选）（2025·虚拟省模考）（5分）在 $\triangle ABC$ 中，$\angle A=60^\circ$，求 $\dfrac{13}{3}$ 与 $p+q+r=5,pq+qr+rp=3$ 的值____。"
        stem_b = (
            r"变式：在 △ABC 中，$∠A=60°$，求 $\frac{13}{3}$ 与 $p+q+r=5, pq+qr+rp=3$ 的值\underline{\hspace{2em}}。"
        )
        exact_a, stem_a_only, has_opt_a, skel_a, nums_a, atoms_a, _ = library_similarity._normalize_question_parts(
            stem_a
        )
        exact_b, stem_b_only, has_opt_b, skel_b, nums_b, atoms_b, _ = library_similarity._normalize_question_parts(
            stem_b
        )
        self.assertFalse(has_opt_a)
        self.assertFalse(has_opt_b)
        self.assertEqual(exact_a, exact_b)
        self.assertEqual(stem_a_only, stem_b_only)
        self.assertEqual(skel_a, skel_b)
        self.assertEqual(nums_a, ("60", "13", "3", "5", "3"))
        self.assertEqual(nums_b, nums_a)
        self.assertIn("p+q+r=5", atoms_a)
        self.assertIn("pq+qr+rp=3", atoms_a)
        self.assertEqual(atoms_a, atoms_b)
        # Ensure \left and \cdots are never corrupted into <=ft or *s.
        norm_left = library_similarity.normalize_exact(
            r"已知 $f\left(\dfrac{1}{n}\right)+\cdots+f\left(\dfrac{n-1}{n}\right)=1$。"
        )
        self.assertNotIn("<=ft", norm_left)
        self.assertNotIn("*s", norm_left)

    def test_proof_to_fill_blank_and_same_math_core_detection(self) -> None:
        paper = _create_ready_paper_with_page(self.data_root, "虚构导引书.pdf")
        pub_proof = _create_published_question(
            paper,
            number=4,
            question_type="free_response",
            stem=r"已知 $p,q,r$ 均为实数，且 $p+q+r=7$，$pq+qr+rp=4$，求证：$-2\leq r\leq \dfrac{17}{3}$。",
        )
        pub_fill = _create_published_question(
            paper,
            number=7,
            question_type="fill_blank",
            stem=r"已知实数 $p,q,r$ 满足 $p+q+r=7,pq+qr+rp=4$，则 $r$ 的最大值为________。",
        )
        pub_reworded_a = _create_published_question(
            paper,
            number=11,
            question_type="fill_blank",
            stem=r"拓展　设 $u,v$ 为实数，且 $9u^2+v^2+uv=1$，则 $3u+v$ 的最大值是________。",
        )
        pub_reworded_b = _create_published_question(
            paper,
            number=12,
            question_type="fill_blank",
            stem=r"已知实数 $u,v$ 满足 $9u^2+v^2+uv=1$，则 $3u+v$ 的最大值为____。",
        )
        _unrelated = _create_published_question(
            paper,
            number=99,
            question_type="free_response",
            stem=r"求正实数 $m,n$ 满足 $m+n=7$ 时 $\dfrac{1}{m}+\dfrac{4}{n}$ 的最小值。",
        )

        scan = library_similarity.scan_library_clusters()
        dup_sets = [{it["publication_id"] for it in g["items"]} for g in scan["duplicate_groups"]]
        self.assertIn({str(pub_reworded_a.pk), str(pub_reworded_b.pk)}, dup_sets)

        var_sets = [{pair["a"]["publication_id"], pair["b"]["publication_id"]} for pair in scan["variant_suggestions"]]
        self.assertIn({str(pub_proof.pk), str(pub_fill.pk)}, var_sets)
        # Unrelated question must not falsely pair with proof/fill.
        self.assertFalse(any(str(_unrelated.pk) in pair for pair in var_sets))

        # Review matching also catches proof <-> fill_blank cross-type match.
        paper_in = _create_ready_paper_with_page(self.data_root, "新录测试卷.pdf")
        q_in = Question.objects.create(
            paper=paper_in,
            number=1,
            question_type="fill_blank",
            body_mode="text",
            stem=r"已知实数 $p,q,r$ 满足 $p+q+r=7$ 且 $pq+qr+rp=4$，则 $r$ 的最小值为____。",
        )
        matches = library_similarity.find_matches_for_paper(paper_in, [q_in])[q_in.pk]
        matched_ids = {m["publication_id"] for m in matches}
        self.assertTrue({str(pub_proof.pk), str(pub_fill.pk)} & matched_ids)

    def test_long_stem_autojunk_and_high_df_trigram_recall(self) -> None:
        paper = _create_ready_paper_with_page(self.data_root, "长题干测试.pdf")
        common_prefix = (
            "在平面直角坐标系中，已知椭圆的标准方程与直线相交于两个不同的点，记坐标原点到直线的距离为常数，设参数"
        )
        long_tail = "，".join(f"第{i}问求动点轨迹方程与弦长最值及面积表达式" for i in range(1, 15))
        pub_long = _create_published_question(
            paper, number=1, stem=f"{common_prefix} $k=2$，{long_tail}，求实数 $k$ 的取值范围。"
        )
        # Fillers share common_prefix so its trigrams exceed max_df.
        for idx in range(12):
            _create_published_question(
                paper, number=10 + idx, stem=f"{common_prefix} $t={idx + 10}$，求第{idx + 1}条辅助线的斜率与截距之积。"
            )
        paper_in = _create_ready_paper_with_page(self.data_root, "长题复现.pdf")
        q_long = Question.objects.create(
            paper=paper_in,
            number=1,
            body_mode="text",
            stem=f"{common_prefix} $k=2$，{long_tail}，求参数 $k$ 的取值范围！",
        )
        matches = library_similarity.find_matches_for_paper(paper_in, [q_long])[q_long.pk]
        self.assertEqual(matches[0]["publication_id"], str(pub_long.pk))
        self.assertEqual(matches[0]["kind"], "duplicate")

    def test_single_question_similar_endpoint_and_source_image_fallback(self) -> None:
        paper = _create_ready_paper_with_page(self.data_root, "单题检索卷.pdf")
        pub_target = _create_published_question(
            paper,
            number=1,
            question_type="free_response",
            stem=r"已知 $p,q,r$ 均为实数，且 $p+q+r=7$，$pq+qr+rp=4$，求证：$-2\leq r\leq \dfrac{17}{3}$。",
        )
        pub_peer = _create_published_question(
            paper,
            number=2,
            question_type="fill_blank",
            stem=r"已知实数 $p,q,r$ 满足 $p+q+r=7,pq+qr+rp=4$，则 $r$ 的最大值为________。",
        )
        pub_var = _create_published_question(
            paper,
            number=3,
            question_type="fill_blank",
            stem=r"已知实数 $p,q,r$ 满足 $p+q+r=9,pq+qr+rp=5$，则 $r$ 的最大值为________。",
        )
        library_similarity.bind_variant_group([str(pub_target.pk), str(pub_var.pk)])

        res = self.client.get(f"/api/library/{pub_target.pk}/similar?limit=5")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["mode"], "text")
        ids = [it["publication_id"] for it in body["items"]]
        self.assertEqual(ids[0], str(pub_peer.pk))
        self.assertIn(str(pub_var.pk), ids)
        var_row = next(it for it in body["items"] if it["publication_id"] == str(pub_var.pk))
        self.assertTrue(var_row["already_variant_peer"])

        # Pure source_image with a shared tag falls back to tag matching.
        tag = LibraryTag.objects.create(name="不等式放缩", kind=LibraryTag.Kind.KNOWLEDGE)
        LibraryTagAssignment.objects.create(publication=pub_peer, tag=tag, needs_review=False)
        from core import library_tagging

        library_tagging._sync_projection(pub_peer.pk)

        pub_img = PublishedQuestion.objects.create(
            paper=paper,
            number=4,
            version=1,
            question_type="unknown",
            content={"body_mode": "source_image", "stem": ""},
            content_hash=library.content_hash({"body_mode": "source_image", "stem": ""}),
        )
        LibraryTagAssignment.objects.create(publication=pub_img, tag=tag, needs_review=False)
        library_tagging._sync_projection(pub_img.pk)

        img_res = self.client.get(f"/api/library/{pub_img.pk}/similar?limit=5")
        self.assertEqual(img_res.status_code, 200)
        img_body = img_res.json()
        self.assertEqual(img_body["mode"], "tag_fallback")
        self.assertEqual(img_body["items"][0]["publication_id"], str(pub_peer.pk))
        self.assertEqual(img_body["items"][0]["kind"], "tag_related")

        # Missing/withdrawn publication returns 404.
        missing_res = self.client.get(f"/api/library/{uuid.uuid4()}/similar")
        self.assertEqual(missing_res.status_code, 404)

    def test_match_payload_includes_source_locator_and_detail_folder_paths(self) -> None:
        from core import library_folders

        paper_src = _create_ready_paper_with_page(self.data_root, filename="必修第一册.pdf")
        paper_src.pages = [
            {"page_idx": 0, "width": 1000, "height": 1400},
            {"page_idx": 1, "width": 1000, "height": 1400},
            {"page_idx": 2, "width": 1000, "height": 1400},
        ]
        paper_src.save(update_fields=["pages"])

        q_src = Question.objects.create(
            paper=paper_src,
            number=259,
            section="3.2.1 单调性与最大（小）值",
            origin="2025·教材练习",
            question_type="fill_blank",
            body_mode="text",
            stem=r"已知函数 $f(x)=4x^2-kx-8$ 在 $[5,20]$ 上具有单调性，求实数 $k$ 的取值范围。",
            regions=[{"page_idx": 2, "bbox": [80, 100, 900, 260]}, {"page_idx": 1, "bbox": [80, 620, 900, 820]}],
            regions_auto=[{"page_idx": 1, "bbox": [80, 620, 900, 820]}],
            figure_review={"status": "ok"},
            state=Question.State.GREEN,
        )
        pub, _created = _approve_and_publish(q_src)

        paper_in = Paper.objects.create(filename="学生错题卷.pdf", status=Paper.Status.READY)
        q_in = Question.objects.create(
            paper=paper_in,
            number=13,
            question_type="fill_blank",
            stem=r"已知函数 $f(x)=4x^2-kx-8$ 在 $[5,10]$ 上具有单调性，则实数 $k$ 的范围________。",
        )

        matches = library_similarity.find_matches_for_paper(paper_in, [q_in])[q_in.pk]
        hit = next(item for item in matches if item["publication_id"] == str(pub.pk))
        self.assertEqual(hit["document_id"], str(paper_src.pk))
        self.assertEqual(hit["draft_id"], q_src.pk)
        # 跨页题目应按最小页码计算 1-based page 与 0-based page_idx
        self.assertEqual(hit["page"], 2)
        self.assertEqual(hit["page_idx"], 1)
        self.assertEqual(hit["section"], "3.2.1 单调性与最大（小）值")
        self.assertEqual(hit["origin"], "2025·教材练习")
        self.assertTrue(hit["has_source_paper"])

        # 验证多层自定义文件夹路径与资料父级放置路径
        state = library_folders._empty_state()
        state["user_folders"] = [
            {"id": "uf_root", "name": "高一数学", "parentId": None, "questionIds": [], "createdAt": 1700000000000},
            {
                "id": "uf_child",
                "name": "二次函数专项",
                "parentId": "uf_root",
                "questionIds": [str(pub.pk)],
                "createdAt": 1700000001000,
            },
            {"id": "uf_books", "name": "教材库", "parentId": None, "questionIds": [], "createdAt": 1700000002000},
        ]
        state["doc_placements"] = {str(paper_src.pk): {"parentId": "uf_books"}}
        library_folders._save_unlocked(state)

        paths = library_folders.publication_folder_paths(str(pub.pk), str(paper_src.pk))
        self.assertEqual(paths, ["高一数学 / 二次函数专项", "教材库"])

        detail_res = self.client.get(f"/api/library/{pub.pk}")
        self.assertEqual(detail_res.status_code, 200)
        self.assertEqual(detail_res.json().get("folder_paths"), ["高一数学 / 二次函数专项", "教材库"])

        light_res = self.client.get(f"/api/library/{pub.pk}?light=1")
        self.assertEqual(light_res.status_code, 200)
        self.assertEqual(light_res.get("Cache-Control"), "no-store")
        self.assertNotIn("folder_paths", light_res.json())

    def test_detail_folder_paths_under_book_root_with_custom_tree(self) -> None:
        """挂在 book: 根目录自定义树下的题目，详情接口应能解析资料名而不是 500。"""
        from core import library_folders

        paper_src = _create_ready_paper_with_page(self.data_root, filename="必修第一册.pdf")
        paper_src.task_name = "必修第一册 同步练习册"
        paper_src.save(update_fields=["task_name"])
        pub = _create_published_question(paper_src, number=1, stem="集合的概念", question_type="fill_blank")

        state = library_folders._empty_state()
        state["user_folders"] = [
            {
                "id": "uf_book_root",
                "name": "第一章 集合",
                "parentId": f"book:{paper_src.pk}",
                "questionIds": [],
                "createdAt": 1700000000000,
            },
            {
                "id": "uf_lesson",
                "name": "第1课时 集合的含义",
                "parentId": "uf_book_root",
                "questionIds": [str(pub.pk)],
                "createdAt": 1700000001000,
            },
        ]
        library_folders._save_unlocked(state)

        expected = "必修第一册 同步练习册 / 第一章 集合 / 第1课时 集合的含义"
        paths = library_folders.publication_folder_paths(str(pub.pk), str(paper_src.pk))
        self.assertEqual(paths, [expected])

        detail_res = self.client.get(f"/api/library/{pub.pk}")
        self.assertEqual(detail_res.status_code, 200)
        self.assertEqual(detail_res.json().get("folder_paths"), [expected])

    def test_publication_folder_paths_under_book_and_paper_uses_task_name_and_filename(self) -> None:
        from core import library_folders

        book_paper = _create_ready_paper_with_page(self.data_root, filename="book-raw.pdf")
        book_paper.material_type = Paper.MaterialType.BOOK
        book_paper.task_name = "必修第二册"
        book_paper.save(update_fields=["material_type", "task_name"])
        exam_paper = _create_ready_paper_with_page(self.data_root, filename="模拟卷A.pdf")
        exam_paper.material_type = Paper.MaterialType.EXAM
        exam_paper.task_name = ""
        exam_paper.save(update_fields=["material_type", "task_name"])
        pub = _create_published_question(
            book_paper, number=6, question_type="free_response", stem=r"已知 $|\vec{a}+\vec{b}|=1$，求 $|\vec{a}|$。"
        )

        state = library_folders._empty_state()
        state["user_folders"] = [
            {
                "id": "uf_book_child",
                "name": "练习",
                "parentId": f"book:{book_paper.pk}",
                "questionIds": [str(pub.pk)],
                "createdAt": 1700000000000,
            },
            {
                "id": "uf_exam_child",
                "name": "错题",
                "parentId": f"paper:{exam_paper.pk}",
                "questionIds": [str(pub.pk)],
                "createdAt": 1700000001000,
            },
        ]
        library_folders._save_unlocked(state)

        paths = library_folders.publication_folder_paths(str(pub.pk), str(book_paper.pk))
        self.assertEqual(paths, ["必修第二册 / 练习", "模拟卷A.pdf / 错题"])

        detail_res = self.client.get(f"/api/library/{pub.pk}")
        self.assertEqual(detail_res.status_code, 200, detail_res.content)
        self.assertEqual(detail_res.get("Cache-Control"), "no-store")
        self.assertEqual(detail_res.json().get("folder_paths"), ["必修第二册 / 练习", "模拟卷A.pdf / 错题"])

    def test_review_preference_bind_variant_copy_tags_merges_without_overwriting(self) -> None:
        paper_src = _create_ready_paper_with_page(self.data_root, filename="原题库卷.pdf")
        pub_src = _create_published_question(
            paper_src,
            number=1,
            question_type="fill_blank",
            stem=r"已知函数 $f(x)=2x^2-kx+1$ 在 $[3,10]$ 上单调递增，求 $k$ 的取值范围。",
        )
        tag_keep = LibraryTag.objects.create(name="原有手选标签", kind=LibraryTag.Kind.KNOWLEDGE, active=True)
        tag_inherit = LibraryTag.objects.create(name="二次函数", kind=LibraryTag.Kind.KNOWLEDGE, active=True)
        tag_pending = LibraryTag.objects.create(name="待审标签", kind=LibraryTag.Kind.KNOWLEDGE, active=True)
        tag_inactive = LibraryTag.objects.create(name="停用标签", kind=LibraryTag.Kind.KNOWLEDGE, active=False)

        LibraryTagAssignment.objects.create(publication=pub_src, tag=tag_inherit, needs_review=False)
        LibraryTagAssignment.objects.create(publication=pub_src, tag=tag_pending, needs_review=True)
        LibraryTagAssignment.objects.create(publication=pub_src, tag=tag_inactive, needs_review=False)

        paper_in = _create_ready_paper_with_page(self.data_root, filename="变式卷.pdf")
        q_in = Question.objects.create(
            paper=paper_in,
            number=2,
            question_type="fill_blank",
            body_mode="text",
            stem=r"已知函数 $f(x)=2x^2-kx+1$ 在 $[3,20]$ 上单调递增，求 $k$ 的取值范围。",
            regions=[{"page_idx": 0, "bbox": [50, 80, 920, 320]}],
            regions_auto=[{"page_idx": 0, "bbox": [50, 80, 920, 320]}],
            figure_review={"status": "ok"},
            state=Question.State.GREEN,
            intake_tag_ids=[str(tag_keep.pk)],
        )

        # copy_tags=False 不改动现有待审标签
        res_no_copy = self.client.post(
            f"/api/questions/{q_in.pk}/similarity-preference",
            data=json.dumps({"target_publication_id": str(pub_src.pk), "mode": "bind_variant", "copy_tags": False}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res_no_copy.status_code, 200, res_no_copy.content)
        self.assertEqual(res_no_copy.json()["copied_tag_count"], 0)
        self.assertEqual(res_no_copy.json()["intake_tags"], [str(tag_keep.pk)])

        # copy_tags=True 仅追加已确认且活跃的标签，保留原标签顺序
        res_copy = self.client.post(
            f"/api/questions/{q_in.pk}/similarity-preference",
            data=json.dumps({"target_publication_id": str(pub_src.pk), "mode": "bind_variant", "copy_tags": True}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res_copy.status_code, 200, res_copy.content)
        body = res_copy.json()
        self.assertEqual(body["copied_tag_count"], 1)
        self.assertEqual(body["intake_tags"], [str(tag_keep.pk), str(tag_inherit.pk)])

        q_in.refresh_from_db()
        pub_new, _created = _approve_and_publish(q_in)
        pub_src.refresh_from_db()
        pub_new.refresh_from_db()
        self.assertEqual(pub_new.extras.get("variant_group_id"), pub_src.extras.get("variant_group_id"))
        assigned_ids = {
            str(tid)
            for tid in LibraryTagAssignment.objects.filter(publication=pub_new).values_list("tag_id", flat=True)
        }
        self.assertEqual(assigned_ids, {str(tag_keep.pk), str(tag_inherit.pk)})
