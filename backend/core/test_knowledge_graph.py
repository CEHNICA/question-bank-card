"""Tests for the Knowledge Graph plugin (tiyouju-knowledge-graph)."""

from __future__ import annotations

import io
import json
import tempfile
import zipfile
from pathlib import Path
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings

from . import knowledge_graph, library_transfer, plugins
from .models import LibraryTag, LibraryTagAssignment, LibraryTagRelation, Paper, PublishedQuestion, Question


def _zip_bytes(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, raw in entries.items():
            zf.writestr(name, raw)
    return buf.getvalue()


class KnowledgeGraphPluginTests(TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = Path(self._tmp.name)
        self.data_root = root / "data"
        self.plugins_root = root / "plugins"
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.plugins_root.mkdir(parents=True, exist_ok=True)
        knowledge_graph._PACK_CACHE.clear()

        # Seed isolated fictional question bank data
        self.paper = Paper.objects.create(filename="Mock-Algebra-2026.pdf", status="done")
        self.q1_card = Question.objects.create(
            paper=self.paper, number=1, stem="用配方法解 x^2+4x-5=0", state="approved"
        )
        self.q2_card = Question.objects.create(
            paper=self.paper, number=2, stem="结合完全平方公式与配方法求二次函数最值", state="approved"
        )
        self.pub1 = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.q1_card,
            source_filename=self.paper.filename,
            number=1,
            question_type="解答题",
            version=1,
            content={"stem": "用配方法解 $x^2+4x-5=0$", "answer": "$x_1=1, x_2=-5$"},
            content_hash="1" * 64,
        )
        self.pub2 = PublishedQuestion.objects.create(
            paper=self.paper,
            question=self.q2_card,
            source_filename=self.paper.filename,
            number=2,
            question_type="解答题",
            version=1,
            content={"stem": "结合完全平方公式与配方法求最值"},
            content_hash="2" * 64,
        )
        self.tag_square = LibraryTag.objects.create(name="完全平方公式", kind=LibraryTag.Kind.KNOWLEDGE)
        self.tag_complete = LibraryTag.objects.create(name="配方法", kind=LibraryTag.Kind.KNOWLEDGE)
        self.tag_quad = LibraryTag.objects.create(name="二次函数最值", kind=LibraryTag.Kind.KNOWLEDGE)
        self.tag_method = LibraryTag.objects.create(name="配方变形法", kind=LibraryTag.Kind.METHOD)
        LibraryTagRelation.objects.create(
            parent=self.tag_square, child=self.tag_complete, relation_type=LibraryTagRelation.Type.HIERARCHY
        )
        LibraryTagRelation.objects.create(
            parent=self.tag_complete, child=self.tag_method, relation_type=LibraryTagRelation.Type.RELATED_METHOD
        )
        LibraryTagAssignment.objects.create(publication=self.pub1, tag=self.tag_complete)
        LibraryTagAssignment.objects.create(publication=self.pub2, tag=self.tag_square)
        LibraryTagAssignment.objects.create(publication=self.pub2, tag=self.tag_complete)
        LibraryTagAssignment.objects.create(publication=self.pub2, tag=self.tag_quad)

    def _headers(self) -> dict[str, str]:
        return {"HTTP_X_QB_REQUEST": "1"}

    def _enable_plugin(self) -> None:
        resp = self.client.post(
            f"/api/plugins/{plugins.PLUGIN_KNOWLEDGE_GRAPH}/toggle",
            data=json.dumps({"enabled": True}),
            content_type="application/json",
            **self._headers(),
        )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.json()["plugin"]["enabled"])

    def test_disabled_by_default_blocks_api_and_page_loads(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self.assertFalse(plugins.is_plugin_enabled(plugins.PLUGIN_KNOWLEDGE_GRAPH))
            resp = self.client.get("/api/knowledge-graph/packs")
            self.assertEqual(resp.status_code, 403)
            self.assertTrue(resp.json()["plugin_disabled"])

            page_resp = self.client.get("/knowledge-graph")
            self.assertEqual(page_resp.status_code, 200)
            self.assertIn("kgDisabledGate", page_resp.content.decode("utf-8"))

    def test_virtual_library_pack_builds_hierarchy_and_cooccurrence(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self._enable_plugin()
            packs_resp = self.client.get("/api/knowledge-graph/packs")
            self.assertEqual(packs_resp.status_code, 200)
            body = packs_resp.json()
            self.assertEqual(body["default_pack_id"], knowledge_graph.LIBRARY_PACK_ID)

            focus_id = f"tag:{self.tag_complete.id}"
            graph_resp = self.client.get(
                f"/api/knowledge-graph/packs/{knowledge_graph.LIBRARY_PACK_ID}/graph",
                {"focus_id": focus_id, "up_depth": "2", "down_depth": "2"},
            )
            self.assertEqual(graph_resp.status_code, 200)
            g = graph_resp.json()
            node_ids = {n["id"] for n in g["nodes"]}
            self.assertIn(focus_id, node_ids)
            self.assertIn(f"tag:{self.tag_square.id}", node_ids)
            self.assertIn(f"tag:{self.tag_method.id}", node_ids)
            self.assertIn(f"tag:{self.tag_quad.id}", node_ids)

            co_edges = [e for e in g["edges"] if e["strength"] == "cooccurrence"]
            self.assertTrue(len(co_edges) >= 1)
            self.assertTrue(any(str(self.pub2.id) in e["question_ids"] for e in co_edges))

            detail_resp = self.client.get(
                f"/api/knowledge-graph/packs/{knowledge_graph.LIBRARY_PACK_ID}/nodes/{focus_id}"
            )
            self.assertEqual(detail_resp.status_code, 200)
            detail = detail_resp.json()
            self.assertEqual(detail["question_count"], 2)
            self.assertTrue(len(detail["cooccurrences"]) >= 1)

    def test_import_cn_math_taxonomy_zip_alignment_and_zip_slip_rejection(self) -> None:
        sample_topics = [
            {
                "id": "cnm_101",
                "name": "完全平方公式",
                "domain": "数与代数",
                "grade": 8,
                "semester": "上",
                "chapter": "八上 第十四章 整式的乘法与因式分解",
                "type": "procedural",
                "description": "掌握两数和与差的完全平方展开与逆用。",
                "mastery_criteria": ["能正确展开 (a±b)^2", "能逆用公式识别完全平方式"],
                "standards": [{"id": "cms-2022:4.1.1", "confidence": "exact"}],
            },
            {
                "id": "cnm_221",
                "name": "配方法",
                "domain": "数与代数",
                "grade": 9,
                "semester": "上",
                "chapter": "九上 第二十五章 一元二次方程",
                "type": "procedural",
                "description": "通过配成完全平方式解一元二次方程。",
                "mastery_criteria": ["能将二次项系数化为 1 并配方"],
                "diagnostic_question": {"question": "用配方法将 $x^2+6x+2$ 变形", "answer": "$(x+3)^2-7$"},
                "standards": [{"id": "cms-2022:4.2.1", "confidence": "exact"}],
            },
            {
                "id": "cnm_305",
                "name": "二次函数的顶点式",
                "domain": "数与代数",
                "grade": 9,
                "semester": "上",
                "chapter": "九上 第二十六章 二次函数",
                "type": "conceptual",
                "description": "将一般式配方得到顶点式并求最值。",
            },
        ]
        sample_deps = [
            {
                "topicId": "cnm_221",
                "prerequisiteId": "cnm_101",
                "strength": "hard",
                "reason": "配方法核心步骤是逆用完全平方公式",
            },
            {
                "topicId": "cnm_305",
                "prerequisiteId": "cnm_221",
                "strength": "hard",
                "reason": "把二次函数一般式化为顶点式依赖配方法",
            },
            {
                "topicId": "cnm_305",
                "prerequisiteId": "cnm_101",
                "strength": "soft",
                "reason": "熟悉完全平方结构有助于心算顶点坐标",
            },
        ]
        sample_standards = [{"id": "cms-2022:4.2.1", "text": "理解配方法，能用配方法解数字系数的一元二次方程。"}]

        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self._enable_plugin()

            # 1) Reject zip-slip path traversal
            evil_zip = _zip_bytes({"../evil.json": b"[]"})
            bad_resp = self.client.post(
                "/api/knowledge-graph/packs/import",
                data={"file": SimpleUploadedFile("bad.zip", evil_zip, content_type="application/zip")},
                **self._headers(),
            )
            self.assertEqual(bad_resp.status_code, 400)

            # 2) Valid cn-math-taxonomy style zip import
            good_zip = _zip_bytes(
                {
                    "cn-math-taxonomy/data/topics.json": json.dumps(sample_topics, ensure_ascii=False).encode("utf-8"),
                    "cn-math-taxonomy/data/dependencies.json": json.dumps(sample_deps, ensure_ascii=False).encode(
                        "utf-8"
                    ),
                    "cn-math-taxonomy/data/cn-curriculum-standards.json": json.dumps(
                        sample_standards, ensure_ascii=False
                    ).encode("utf-8"),
                }
            )
            imp_resp = self.client.post(
                "/api/knowledge-graph/packs/import",
                data={
                    "file": SimpleUploadedFile(
                        "cn-math-taxonomy-data-v2026.12.11.zip", good_zip, content_type="application/zip"
                    )
                },
                **self._headers(),
            )
            self.assertEqual(imp_resp.status_code, 200)
            pack_info = imp_resp.json()["pack"]
            self.assertEqual(pack_info["id"], "cn-math-taxonomy")
            self.assertEqual(pack_info["license"], "CC BY-NC 4.0")
            self.assertEqual(pack_info["topic_count"], 3)
            self.assertEqual(pack_info["dependency_count"], 3)

            # 3) Focus trace on cnm_305 traces hard spine back to cnm_221 -> cnm_101
            graph_resp = self.client.get(
                "/api/knowledge-graph/packs/cn-math-taxonomy/graph",
                {"subject": "math", "mode": "focus", "focus_id": "cnm_305", "up_depth": "2", "include_soft": "0"},
            )
            self.assertEqual(graph_resp.status_code, 200)
            g = graph_resp.json()
            self.assertEqual(g["hard_spine_ids"], ["cnm_305", "cnm_221", "cnm_101"])
            self.assertFalse(any(e["strength"] == "soft" for e in g["edges"]))

            # 4) Auto-alignment matches "配方法" and "完全平方公式"; manual bind attaches "二次函数最值" to cnm_305
            d_221 = self.client.get("/api/knowledge-graph/packs/cn-math-taxonomy/nodes/cnm_221").json()
            self.assertEqual(d_221["question_count"], 2)
            self.assertEqual(d_221["topic"]["standards_resolved"][0]["text"], sample_standards[0]["text"])

            bind_resp = self.client.post(
                "/api/knowledge-graph/packs/cn-math-taxonomy/nodes/cnm_305/mapping",
                data=json.dumps({"tag_id": str(self.tag_quad.id), "action": "bind"}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(bind_resp.status_code, 200)
            bound_detail = bind_resp.json()
            self.assertEqual(bound_detail["question_count"], 1)
            self.assertEqual(len(bound_detail["chain_question_ids"]), 2)

            # 5) Backup includes plugin user data under plugins/tiyouju-knowledge-graph/data/
            bundled = {p.relative_to(self.data_root).as_posix() for p in library_transfer._bundle_files(self.data_root)}
            self.assertIn("plugins/tiyouju-knowledge-graph/data/packs/cn-math-taxonomy.json", bundled)
            self.assertIn("plugins/tiyouju-knowledge-graph/data/mappings.json", bundled)

    def test_remote_fetch_requires_cc_by_nc_ack_and_custom_pack_crud(self) -> None:
        with override_settings(DATA_ROOT=self.data_root, PLUGINS_ROOT=self.plugins_root):
            self._enable_plugin()

            # Must refuse remote download without non-commercial acknowledgment
            no_ack = self.client.post(
                "/api/knowledge-graph/packs/fetch-cn-math-taxonomy",
                data=json.dumps({"acknowledge_non_commercial": False}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(no_ack.status_code, 400)

            # Reject untrusted remote host
            with self.assertRaises(knowledge_graph.KnowledgeGraphError):
                knowledge_graph._http_get_bytes("https://evil.example.com/topics.json")

            # Mocked remote fetch succeeds with acknowledgment
            release_meta = json.dumps(
                {
                    "tag_name": "v2026.12.11",
                    "assets": [
                        {
                            "name": "cn-math-taxonomy-data-v2026.12.11.zip",
                            "browser_download_url": "https://github.com/xiaoyang111222/cn-math-taxonomy/releases/download/v2026.12.11/cn-math-taxonomy-data-v2026.12.11.zip",
                        }
                    ],
                }
            ).encode("utf-8")
            fake_zip = _zip_bytes(
                {
                    "data/topics.json": json.dumps([{"id": "cnm_p001", "name": "1到5各数的认识", "grade": 1}]).encode(
                        "utf-8"
                    ),
                    "data/dependencies.json": b"[]",
                }
            )
            with mock.patch.object(knowledge_graph, "_http_get_bytes", side_effect=[release_meta, fake_zip]):
                ok_fetch = self.client.post(
                    "/api/knowledge-graph/packs/fetch-cn-math-taxonomy",
                    data=json.dumps({"acknowledge_non_commercial": True}),
                    content_type="application/json",
                    **self._headers(),
                )
            self.assertEqual(ok_fetch.status_code, 200)
            self.assertEqual(ok_fetch.json()["pack"]["version"], "v2026.12.11")

            # Custom editable pack CRUD + export + delete
            create_resp = self.client.post(
                "/api/knowledge-graph/packs",
                data=json.dumps({"name": "考研数学一", "subject": "math", "description": "高数核心先修"}),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(create_resp.status_code, 201)
            pid = create_resp.json()["pack"]["id"]

            n1 = self.client.post(
                f"/api/knowledge-graph/packs/{pid}/nodes",
                data=json.dumps({"name": "函数极限", "domain": "微积分", "chapter": "第一章"}),
                content_type="application/json",
                **self._headers(),
            ).json()["node"]
            n2 = self.client.post(
                f"/api/knowledge-graph/packs/{pid}/nodes",
                data=json.dumps({"name": "拉格朗日中值定理", "domain": "微积分", "chapter": "第三章"}),
                content_type="application/json",
                **self._headers(),
            ).json()["node"]

            edge_resp = self.client.post(
                f"/api/knowledge-graph/packs/{pid}/edges",
                data=json.dumps(
                    {
                        "prerequisite_id": n1["id"],
                        "topic_id": n2["id"],
                        "strength": "hard",
                        "reason": "可导性定义基于极限存在",
                    }
                ),
                content_type="application/json",
                **self._headers(),
            )
            self.assertEqual(edge_resp.status_code, 201)
            edge_id = edge_resp.json()["edge"]["id"]

            exp_resp = self.client.get(f"/api/knowledge-graph/packs/{pid}/export")
            self.assertEqual(exp_resp.status_code, 200)
            exported = json.loads(exp_resp.content.decode("utf-8"))
            self.assertEqual(len(exported["topics"]), 2)
            self.assertEqual(len(exported["dependencies"]), 1)

            del_edge = self.client.delete(f"/api/knowledge-graph/packs/{pid}/edges/{edge_id}", **self._headers())
            self.assertEqual(del_edge.status_code, 200)

            del_pack = self.client.delete(f"/api/knowledge-graph/packs/{pid}", **self._headers())
            self.assertEqual(del_pack.status_code, 200)
