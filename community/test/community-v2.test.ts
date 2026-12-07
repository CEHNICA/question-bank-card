import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { trimMathExcerpt } from "../worker/src/packs.ts";
// @ts-expect-error 前端是原生 JS 模块
import { latexToReadableMath } from "../web/src/poster.js";
import { Client, makeEnv, makePackZip, packForm, promoteAdmin, setPayment, stubTurnstile } from "./helpers.ts";

let restore: () => void;
before(() => {
  restore = stubTurnstile();
});
after(() => restore());

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0X8AAAAASUVORK5CYII=";

async function setup() {
  const env = makeEnv();
  const author = new Client(env);
  await author.register("teacher_a");
  const admin = new Client(env);
  await admin.register("admin_v2");
  promoteAdmin(env, "admin_v2");
  const reader = new Client(env);
  await reader.register("teacher_b");
  const stranger = new Client(env);
  await stranger.register("teacher_c");
  return { env, author, admin, reader, stranger, anonymous: new Client(env) };
}

test("trimMathExcerpt avoids slicing inside LaTeX spans and poster converts readable math", () => {
  const stem = "（虚构）已知函数 $f(x)=x^2+\\frac{1}{x}-2\\ln x$ 在区间 $(0,+\\infty)$ 上存在唯一极值点，求实数 $a$ 的取值范围。";
  const short = trimMathExcerpt(stem, 24);
  const dollarCount = (short.match(/\$/g) || []).length;
  assert.equal(dollarCount % 2, 0, `不应在公式中间截断: ${short}`);

  const readable = latexToReadableMath("已知 $\\frac{x^2}{2} + \\sqrt{x} \\le \\pi$，则 $x \\in (0, +\\infty)$");
  assert.ok(readable.includes("x²/2"));
  assert.ok(readable.includes("√(x)"));
  assert.ok(readable.includes("≤ π"));
  assert.ok(readable.includes("∞"));
  assert.equal(readable.includes("\\"), false);
});

test("3-layer discovery filters, card previews, stats, and paid OneNote thumbnail protection", async () => {
  const { author, admin, reader, anonymous } = await setup();
  await setPayment(author);

  const packZip = makePackZip({
    preview: {
      format: 1,
      counts: { papers: 1, questions: 10, tags: 2 },
      stats: { answered: 9, with_figures: 4, tagged: 10 },
      question_types: { free_response: 10 },
      tags: [{ name: "导数", questions: 10 }],
      samples: [{ number: 1, question_type: "free_response", stem: "（虚构）讨论 $f(x)=e^x-ax$ 的单调性。", options: [], figures: 1 }],
      papers: [{ title: "（虚构）导数专题", questions: 10 }],
      has_onenote_notes: true,
      onenote_count: 5,
      onenote_preview: TINY_PNG,
    },
  });
  const freeSingleZip = makePackZip({
    preview: {
      format: 1,
      counts: { papers: 1, questions: 1, tags: 1 },
      stats: { answered: 1, with_figures: 0, tagged: 1 },
      question_types: { single_choice: 1 },
      tags: [{ name: "圆锥曲线", questions: 1 }],
      samples: [{ number: 12, question_type: "single_choice", stem: "（虚构）椭圆离心率 $e=\\frac{1}{2}$。", options: [{ key: "A", text: "$1$" }], figures: 0 }],
      papers: [{ title: "（虚构）精选单题", questions: 1 }],
      has_onenote_notes: true,
      onenote_count: 1,
      single_question: { question_images: [], figures: [], onenote_pages: [TINY_PNG], images_omitted: 0 },
    },
  });
  const paidSingleZip = makePackZip({
    preview: {
      format: 1,
      counts: { papers: 1, questions: 1, tags: 1 },
      question_types: { free_response: 1 },
      tags: [{ name: "压轴题", questions: 1 }],
      samples: [{ number: 21, question_type: "free_response", stem: "（虚构）付费原创压轴单题。", options: [], figures: 0 }],
      papers: [{ title: "（虚构）原创压轴", questions: 1 }],
      has_onenote_notes: true,
      onenote_count: 1,
      onenote_preview: TINY_PNG,
      single_question: { question_images: [], figures: [], onenote_pages: [TINY_PNG], images_omitted: 0 },
    },
  });

  const p1 = await author.json("POST", "/api/packs", packForm(packZip, { title: "（虚构）导数隐零点专题", tags: "导数,压轴" }));
  const p2 = await author.json("POST", "/api/packs", packForm(freeSingleZip, { title: "（虚构）免费圆锥曲线单题", tags: "圆锥曲线" }));
  const p3 = await author.json("POST", "/api/packs", packForm(paidSingleZip, { title: "（虚构）付费原创单题", tags: "导数", originality: "original", price_yuan: "5" }));
  for (const id of [p1.data.id, p2.data.id, p3.data.id]) {
    await admin.json("POST", `/api/admin/packs/${id}/review`, { action: "approve" });
  }

  const all = await anonymous.json("GET", "/api/packs");
  assert.equal(all.data.packs.length, 3);
  assert.deepEqual(all.data.kind_counts, { all: 3, single: 2, pack: 1, onenote: 3, original: 1 });
  assert.ok(all.data.hot_tags.some((t: { name: string }) => t.name === "导数"));

  const multi = await anonymous.json("GET", "/api/packs?kind=pack");
  assert.equal(multi.data.packs.length, 1);
  assert.equal(multi.data.packs[0].id, p1.data.id);
  assert.deepEqual(multi.data.packs[0].card_preview.stats, { answered: 9, with_figures: 4, tagged: 10 });
  assert.equal(multi.data.packs[0].card_preview.has_onenote_thumb, true);

  const singles = await anonymous.json("GET", "/api/packs?kind=single");
  assert.equal(singles.data.packs.length, 2);
  const paidCard = singles.data.packs.find((x: { id: string }) => x.id === p3.data.id);
  const freeCard = singles.data.packs.find((x: { id: string }) => x.id === p2.data.id);
  assert.equal(paidCard.card_preview.has_onenote_thumb, false, "付费单题不能在列表暴露 OneNote 缩略图");
  assert.equal(freeCard.card_preview.has_onenote_thumb, true);

  const freeThumb = await anonymous.request("GET", `/api/packs/${p2.data.id}/onenote-thumb`);
  assert.equal(freeThumb.status, 200);
  assert.equal(freeThumb.headers.get("Content-Type"), "image/png");
  const lockedThumb = await reader.request("GET", `/api/packs/${p3.data.id}/onenote-thumb`);
  assert.equal(lockedThumb.status, 404, "未购付费单题不可读取板书缩略图");
  const ownerThumb = await author.request("GET", `/api/packs/${p3.data.id}/onenote-thumb`);
  assert.equal(ownerThumb.status, 200, "作者本人可以查看");
});

test("bookmarks, follows, studio profile specialty tags, and pack comments/errata permissions", async () => {
  const { author, admin, reader, stranger } = await setup();
  const prof = await author.json("POST", "/api/me/profile", {
    display_name: "林老师",
    bio: "专注高中导数与解析几何教研",
    specialty_tags: "高中导数，圆锥曲线,一题多解",
  });
  assert.equal(prof.status, 200);
  assert.equal(prof.data.specialty_tags, "高中导数,圆锥曲线,一题多解");

  const up = await author.json("POST", "/api/packs", packForm(makePackZip(), { title: "（虚构）高三一轮讲义" }));
  const packId = up.data.id as string;
  await admin.json("POST", `/api/admin/packs/${packId}/review`, { action: "approve" });

  // 收藏与取消收藏
  const bm1 = await reader.json("POST", `/api/packs/${packId}/bookmark`, {});
  assert.equal(bm1.status, 200);
  assert.deepEqual(bm1.data, { bookmarked: true, bookmark_count: 1 });
  assert.equal((await reader.json("GET", "/api/packs?bookmarked=1")).data.packs.length, 1);
  assert.equal((await reader.json("GET", "/api/me/bookmarks")).data.bookmarks.length, 1);

  // 关注老师
  assert.equal((await author.json("POST", "/api/users/teacher_a/follow", {})).status, 400, "不能关注自己");
  const fl = await reader.json("POST", "/api/users/teacher_a/follow", {});
  assert.equal(fl.status, 200);
  assert.deepEqual(fl.data, { following: true, follower_count: 1 });
  assert.equal((await reader.json("GET", "/api/packs?following=1")).data.packs.length, 1);
  assert.equal((await reader.json("GET", "/api/me/following")).data.following.length, 1);

  const studio = await reader.json("GET", "/api/users/teacher_a");
  assert.equal(studio.data.user.specialty_tags, "高中导数,圆锥曲线,一题多解");
  assert.equal(studio.data.stats.follower_count, 1);
  assert.equal(studio.data.stats.pack_count, 1);
  assert.equal(studio.data.viewer.following, true);

  // 题包留言与勘误反馈
  const c1 = await reader.json("POST", `/api/packs/${packId}/comments`, { kind: "errata", body: "第 2 题答案少了一个负号" });
  assert.equal(c1.status, 201);
  assert.equal(c1.data.kind, "errata");
  const c2 = await reader.json("POST", `/api/packs/${packId}/comments`, { kind: "comment", body: "非常清晰的变式题组！" });
  assert.equal(c2.status, 201);

  const detail = await reader.json("GET", `/api/packs/${packId}`);
  assert.equal(detail.data.comments.length, 2);
  assert.equal(detail.data.viewer.bookmarked, true);
  assert.equal(detail.data.viewer.following_author, true);

  // 权限：无关用户不能删，题包作者可以删
  assert.equal((await stranger.json("DELETE", `/api/pack-comments/${c1.data.id}`)).status, 403);
  assert.equal((await author.json("DELETE", `/api/pack-comments/${c1.data.id}`)).status, 200);
  const afterDel = await reader.json("GET", `/api/packs/${packId}`);
  assert.equal(afterDel.data.comments.length, 1);
});

test("trusted author fast-tracks non-original packs while originals still require pre-moderation", async () => {
  const { author, admin } = await setup();
  const users = await admin.json("GET", "/api/admin/users?q=teacher_a");
  const authorId = users.data.users[0].id;
  const grant = await admin.json("POST", `/api/admin/users/${authorId}/trust`, { trusted: true });
  assert.equal(grant.status, 200);
  assert.equal(grant.data.trusted, true);

  // 直接上传不含原卷 → 自动上架
  const fastDirect = await author.json("POST", "/api/packs", packForm(makePackZip(), { title: "（虚构）可信直发直传" }));
  assert.equal(fastDirect.status, 201);
  assert.equal(fastDirect.data.status, "approved");

  // 流式上传不含原卷 → 自动上架
  const zip = makePackZip();
  const extracted = unzipSync(zip);
  const init = await author.json("POST", "/api/packs/init", {
    title: "（虚构）可信直发流式",
    stage: "高中",
    subject: "数学",
    year: 2026,
    tags: "数列",
    price_yuan: "0",
    originality: "compiled",
    description: "",
    rights_confirmed: true,
    file_size: zip.byteLength,
    manifest: JSON.parse(new TextDecoder().decode(extracted["题有据备份.json"])),
    preview: JSON.parse(new TextDecoder().decode(extracted["community-preview.json"])),
  });
  assert.equal(init.status, 201);
  const done = await author.json("PUT", init.data.upload_url, zip);
  assert.equal(done.status, 200);
  assert.equal(done.data.status, "approved");

  // 安全红线：附带原卷即使可信作者也必须进入待审队列
  const withOrig = await author.json(
    "POST",
    "/api/packs",
    packForm(makePackZip({ includeOriginals: true }), { title: "（虚构）含原卷须审核", originals_confirmed: "1" }),
  );
  assert.equal(withOrig.status, 201);
  assert.equal(withOrig.data.status, "pending");
});

test("OG share landing route /p/:id escapes metadata and hides unapproved packs", async () => {
  const { author, admin, anonymous } = await setup();
  const up = await author.json(
    "POST",
    "/api/packs",
    packForm(makePackZip({ cover: true }), { title: '（虚构）<script>x</script> 导数压轴' }),
  );
  const id = up.data.id as string;

  // 未审核返回 404
  assert.equal((await anonymous.request("GET", `/p/${id}`)).status, 404);

  await admin.json("POST", `/api/admin/packs/${id}/review`, { action: "approve" });
  const res = await anonymous.request("GET", `/p/${id}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('property="og:title"'));
  assert.ok(html.includes(`/api/packs/${id}/cover`));
  assert.ok(html.includes(`location.replace("/#/pack/"`));
  assert.equal(html.includes("<script>x</script>"), false, "标题中的尖括号必须转义");
});

test("purchase notification sends real-time email alert to author and records fulfillment stats", async () => {
  const sentMails: { to: string; subject: string; body: string }[] = [];
  const env = makeEnv({
    RECOVERY_ORIGIN: "https://community.tiyouju.com",
    RECOVERY_GMAIL: "noreply@tiyouju.com",
    RECOVERY_SEND: async (to: string, subject: string, body: string) => {
      sentMails.push({ to, subject, body });
    },
  } as Record<string, unknown>);
  const author = new Client(env);
  await author.register("seller_fast");
  const admin = new Client(env);
  await admin.register("admin_fast");
  promoteAdmin(env, "admin_fast");
  const buyer = new Client(env);
  await buyer.register("buyer_fast");

  const authorRow = env.DB.db.prepare("SELECT id FROM users WHERE username = ?").get("seller_fast") as { id: number };
  env.DB.db.prepare("INSERT INTO recovery_emails (user_id, email) VALUES (?, ?)").run(authorRow.id, "seller@example.com");

  await setPayment(author);
  const up = await author.json(
    "POST",
    "/api/packs",
    packForm(makePackZip(), { title: "（虚构）原创解析几何专题", originality: "original", price_yuan: "19.9" }),
  );
  const packId = up.data.id as string;
  await admin.json("POST", `/api/admin/packs/${packId}/review`, { action: "approve" });

  const buy = await buyer.json("POST", `/api/packs/${packId}/purchase`, { note: "微信已转，昵称张老师" });
  assert.equal(buy.status, 201);
  assert.equal(sentMails.length, 1);
  assert.equal(sentMails[0].to, "seller@example.com");
  assert.match(sentMails[0].subject, /原创解析几何专题/);
  assert.match(sentMails[0].body, /¥19\.9/);
  assert.match(sentMails[0].body, /微信已转，昵称张老师/);

  // 作者开通后，详情页和个人教研室都展示真实开通口碑
  assert.equal((await author.json("POST", `/api/purchase-requests/${buy.data.id}/grant`, {})).status, 200);
  const detail = await buyer.json("GET", `/api/packs/${packId}`);
  assert.equal(detail.data.author.granted_count, 1);
  assert.ok(detail.data.author.avg_grant_minutes >= 1);
});
