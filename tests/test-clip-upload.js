// Node mock tests for clip-upload.js payload assembly and flow.
// A mock only proves the payloads match what we intended to send; it does
// not prove Discord accepts them. On-client test is the real check.
// Run: node tests/test-clip-upload.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

// ---- phoenix mock (installed before requiring the plugin) ----
const calls = { posts: [], native: [], toasts: [], locals: [], chooses: [] };
let pickResult = null;
let slotResponse = null;
let messageResponse = null;
let chooseResult = 0;
let messageQueue = [];
let chooseQueue = [];
const storageData = {};
const settingsValues = { title: "", message: "", participants: "", applicationId: "", uploadFilename: "", diagnostic: false, spoiler: false, remix: false };

function resetMocks() {
  calls.posts = []; calls.native = []; calls.toasts = [];
  calls.locals = []; calls.chooses = [];
  pickResult = {
    ok: true, path: "C:\\Videos\\teamfight.mp4", filename: "teamfight.mp4",
    size: 1000, isMp4: true, brand: "isom", codecs: ["avc1", "mp4a"],
    durationSecs: 30.5, width: 1920, height: 1080,
    hasClipFooter: false, footerMetadata: null, appendBytes: 22,
  };
  slotResponse = {
    ok: true, status: 200,
    json: () => ({ attachments: [{ id: "999", upload_url: "https://upload.example/x", upload_filename: "abc/teamfight.mp4" }] }),
    text: () => "",
  };
  messageResponse = {
    ok: true, status: 200,
    json: () => ({
      id: "555",
      attachments: [{ id: "777", flags: 1, title: "teamfight", clip_created_at: "2027-01-02T00:00:00.000Z", clip_participants: [] }],
    }),
    text: () => "",
  };
  chooseResult = 0;
  messageQueue = [];
  chooseQueue = [];
  Object.assign(settingsValues, { title: "", message: "", participants: "", applicationId: "", uploadFilename: "", diagnostic: false, spoiler: false, remix: false });
}

global.phoenix = {
  log: { info() {}, error() {} },
  settings: { define: () => settingsValues },
  storage: {
    get: (k) => storageData[k],
    set: (k, v) => { storageData[k] = v; },
    delete: (k) => { delete storageData[k]; },
  },
  ui: {
    toast: (m) => calls.toasts.push(m),
    choose: async (opts) => { calls.chooses.push(opts); return chooseQueue.length ? chooseQueue.shift() : chooseResult; },
    addComposerButton: () => {},
  },
  messages: {
    addLocal: (ch, text) => calls.locals.push({ ch, text }),
    onSend: (fn) => { calls.onSend = fn; },
  },
  native: {
    load: async () => 1,
    call: (lib, name, payload) => {
      calls.native.push({ name, payload: JSON.parse(payload) });
      if (name === "pick_clip_file") return JSON.stringify(pickResult);
      if (name === "upload_clip") {
        const req = JSON.parse(payload);
        return JSON.stringify({ ok: true, status: 200, bytesSent: 1000 + (req.appendFooter ? 22 : 0), appendedFooter: req.appendFooter });
      }
      return "{}";
    },
  },
  discord: {
    me: async () => ({ id: "333333333333333333" }),
    onResponse: (filter, fn) => { calls.onResponse = fn; },
    post: async (path, body) => {
      calls.posts.push({ path, body });
      if (path.endsWith("/attachments")) return slotResponse;
      return messageQueue.length ? messageQueue.shift() : messageResponse;
    },
  },
};

// Load the plugin as shipped; its DLL_URL/DLL_SHA256 point at the GitHub
// Release, and the mock native.load accepts them without downloading.
resetMocks();
const source = fs.readFileSync(path.join(__dirname, "..", "clip-upload.js"), "utf8");
const tmpPlugin = path.join(os.tmpdir(), "clip-upload-test-plugin.js");
fs.writeFileSync(tmpPlugin, source);
delete require.cache[tmpPlugin];
const plugin = require(tmpPlugin);

async function main() {
  // parseParticipants
  assert.deepStrictEqual(plugin.parseParticipants(""), { ok: true, ids: [] });
  assert.deepStrictEqual(
    plugin.parseParticipants("111111111111111111, 222222222222222222 111111111111111111"),
    { ok: true, ids: ["111111111111111111", "222222222222222222"] });
  assert.strictEqual(plugin.parseParticipants("not-an-id").ok, false);
  assert.strictEqual(plugin.parseParticipants("123").ok, false);

  // validApplicationId
  assert.deepStrictEqual(plugin.validApplicationId(""), { ok: true, id: null });
  assert.deepStrictEqual(plugin.validApplicationId(" 123456789012345678 "),
    { ok: true, id: "123456789012345678" });
  assert.strictEqual(plugin.validApplicationId("abc").ok, false);

  // titleFromFilename
  assert.strictEqual(plugin.titleFromFilename("teamfight.mp4"), "teamfight");
  assert.strictEqual(plugin.titleFromFilename("a.b.c.mp4"), "a.b.c");

  // slotId is snowflake-shaped digits
  assert.ok(/^\d+$/.test(plugin.slotId(Date.now(), 0.5)));

  // Payload shapes match Equicord ClipUpload's upload.ts field for field:
  // slot id "0", original_content_type, application_id omitted when empty,
  // message carries nonce/channel_id/sticker_ids/type.
  const opts = {
    filename: "teamfight.mp4", totalSize: 1022, nonce: "42",
    channelId: "123456789012345678",
    message: "hi", title: "Epic", participantIds: ["111111111111111111"],
    applicationId: null, spoiler: true, remix: false,
    createdAt: "2027-01-02T00:00:00.000Z",
    uploadedFilename: "abc/teamfight.mp4",
  };
  assert.deepStrictEqual(plugin.buildSlotBody(opts), {
    content: "hi",
    files: [{
      filename: "teamfight.mp4", file_size: 1022, id: "0",
      is_clip: true, is_spoiler: true, is_remix: false, is_thumbnail: false,
      clip_created_at: "2027-01-02T00:00:00.000Z",
      clip_participant_ids: ["111111111111111111"],
      title: "Epic", original_content_type: "video/mp4",
    }],
  });
  assert.deepStrictEqual(plugin.buildMessageBody(opts), {
    content: "hi", nonce: "42", channel_id: "123456789012345678",
    sticker_ids: [], type: 0,
    attachments: [{
      id: "0", filesize: 1022, filename: "teamfight.mp4",
      uploaded_filename: "abc/teamfight.mp4",
      is_clip: true, is_spoiler: true, is_remix: false, is_thumbnail: false,
      clip_created_at: "2027-01-02T00:00:00.000Z",
      clip_participant_ids: ["111111111111111111"],
      title: "Epic",
    }],
  });

  // Full flow: plain MP4 gets the footer appended in flight, so the
  // declared file_size is size + 22 and upload_clip is told to append.
  resetMocks();
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts.length, 2);
  assert.strictEqual(calls.posts[0].path, "/channels/123456789012345678/attachments");
  assert.strictEqual(calls.posts[0].body.files[0].file_size, 1022);
  assert.strictEqual(calls.posts[0].body.files[0].is_clip, true);
  assert.strictEqual(calls.posts[0].body.files[0].title, "teamfight");
  const uploadCall = calls.native.find((c) => c.name === "upload_clip");
  assert.strictEqual(uploadCall.payload.appendFooter, true);
  assert.strictEqual(calls.posts[1].path, "/channels/123456789012345678/messages");
  assert.strictEqual(calls.posts[1].body.attachments[0].uploaded_filename, "abc/teamfight.mp4");
  assert.strictEqual(calls.posts[1].body.attachments[0].filesize, 1022);
  assert.ok(calls.locals[0].text.includes("flags=1"));

  // Already-stamped clip: no append, metadata fills participants/app/title.
  resetMocks();
  pickResult.hasClipFooter = true;
  pickResult.appendBytes = 0;
  pickResult.footerMetadata = {
    applicationId: "123456789012345678", applicationName: "League of Legends",
    users: ["111111111111111111", "222222222222222222"], version: 1,
  };
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts[0].body.files[0].file_size, 1000);
  assert.strictEqual(calls.posts[0].body.files[0].title, "League of Legends");
  assert.deepStrictEqual(calls.posts[0].body.files[0].clip_participant_ids,
    ["111111111111111111", "222222222222222222"]);
  assert.strictEqual(calls.posts[0].body.files[0].application_id, "123456789012345678");
  assert.strictEqual(calls.native.find((c) => c.name === "upload_clip").payload.appendFooter, false);

  // Confirm cancelled: nothing is sent.
  resetMocks();
  chooseQueue = [0, 2]; // pick channel, then cancel at confirm
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts.length, 0);

  // Non-MP4 and bad participant id stop before any request.
  resetMocks();
  pickResult.isMp4 = false;
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts.length, 0);

  resetMocks();
  settingsValues.participants = "oops";
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts.length, 0);

  // 50174 from the message POST is surfaced locally with the hint.
  resetMocks();
  messageResponse = {
    ok: false, status: 400,
    json: () => ({}),
    text: () => '{"message":"Not a valid clip","code":50174}',
  };
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts.length, 2);
  assert.ok(calls.locals[0].text.includes("50174"));
  assert.ok(calls.locals[0].text.includes("H.264"));

  // Composer ctx without channelId (desktop quirk): the channel remembered
  // from a history load is used instead.
  resetMocks();
  calls.onResponse({ method: "GET", path: "/channels/987654321098765432/messages?limit=50", status: 200, body: "[]" });
  chooseQueue = [0, 0]; // pick newest recent channel, then confirm
  await plugin.uploadClip({ channelId: null });
  assert.strictEqual(calls.posts[0].path, "/channels/987654321098765432/attachments");
  assert.ok(calls.chooses[1].message.includes("987654321098765432"));

  // Upload filename override: slot/message use clip.mp4, title from settings.
  resetMocks();
  settingsValues.uploadFilename = "clip.mp4";
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts[0].body.files[0].filename, "clip.mp4");
  assert.strictEqual(calls.posts[1].body.attachments[0].filename, "clip.mp4");

  // Diagnostic mode v2: control ok (author gives self ID), no-footer
  // 50174, spoiler-off clip 500, clip+self succeeds.
  resetMocks();
  chooseQueue = [0, 1]; // pick channel, then diagnostic mode
  settingsValues.spoiler = true;
  const controlOk = {
    ok: true, status: 200,
    json: () => ({ id: "556", author: { id: "333333333333333333" },
      attachments: [{ id: "778" }] }),
    text: () => "",
  };
  const fail50174 = { ok: false, status: 400, json: () => null,
    text: () => "{\"message\":\"Not a valid clip\",\"code\":50174}" };
  const fail500 = { ok: false, status: 500, json: () => null,
    text: () => "{\"message\":\"500\"}" };
  messageQueue = [controlOk, fail50174, fail500, messageResponse];
  await plugin.uploadClip({ channelId: "123456789012345678" });
  assert.strictEqual(calls.posts.length, 8);
  // Attempt 1: plain attachment, no clip fields, original size.
  assert.strictEqual(calls.posts[0].body.files[0].is_clip, undefined);
  assert.strictEqual(calls.posts[0].body.files[0].file_size, 1000);
  // Attempt 2: clip fields but no footer appended, original size.
  assert.strictEqual(calls.posts[2].body.files[0].is_clip, true);
  assert.strictEqual(calls.posts[2].body.files[0].file_size, 1000);
  const uploads = calls.native.filter((c) => c.name === "upload_clip");
  assert.deepStrictEqual(uploads.map((u) => u.payload.appendFooter),
    [false, false, true, true]);
  // Attempt 3: spoiler forced off despite the setting, short name/title.
  assert.strictEqual(calls.posts[4].body.files[0].filename, "clip.mp4");
  assert.strictEqual(calls.posts[4].body.files[0].title, "Clip");
  assert.strictEqual(calls.posts[4].body.files[0].is_spoiler, false);
  assert.deepStrictEqual(calls.posts[4].body.files[0].clip_participant_ids, []);
  // Attempt 4: self (from control author) added as participant.
  assert.deepStrictEqual(calls.posts[6].body.files[0].clip_participant_ids,
    ["333333333333333333"]);
  const report = calls.locals.map((l) => l.text).join("\n");
  assert.ok(report.includes("1 一般附件對照組（非 Clip）：成功"));
  assert.ok(report.includes("2 Clip 無 footer（預期 50174）：失敗（訊息 POST HTTP 400）"));
  assert.ok(report.includes("3 Clip 關劇透/短檔名/短標題：失敗（訊息 POST HTTP 500）"));
  assert.ok(report.includes("4 Clip + 自己為參與者：成功"));

  // Channel detection fallback: ctx has no channelId, recent channels
  // exist -> user picks from the list, upload goes to the picked channel.
  resetMocks();
  storageData.recentChannels = [
    { id: "111111111111111111", at: 2 },
    { id: "222222222222222222", at: 1 },
  ];
  // Reload plugin so it reads persisted recent channels.
  delete require.cache[tmpPlugin];
  const plugin2 = require(tmpPlugin);
  chooseQueue = [1, 0]; // pick second channel, then confirm upload
  await plugin2.uploadClip({});
  assert.strictEqual(calls.chooses[0].title, "選擇目標頻道");
  assert.strictEqual(calls.posts[0].path,
    "/channels/222222222222222222/attachments");
  assert.strictEqual(storageData.recentChannels[0].id, "222222222222222222");
  delete storageData.recentChannels;

  console.log("all clip-upload mock tests passed");
}

main().catch((e) => { console.error(e); process.exit(1); });
