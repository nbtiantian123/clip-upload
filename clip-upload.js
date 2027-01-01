// @name clip-upload
// @description Upload a local MP4 as a Discord Clip: composer button, pick a file, confirm, and it is sent with the Clip presentation (title, participants, Remix) instead of as a plain video attachment. Desktop Windows only (native library).
// @version 0.1.17
// @author Muse 貞德
// @permissions discord-read discord-write messages native
"use strict";
(() => {
  // The native library is hosted on the user's GitHub Release; Sunbird
  // native.load downloads it on first use, verifies the SHA-256, and caches
  // it. A rebuilt DLL needs a new URL and hash here, uploaded before the
  // updated JS is installed.
  const DLL_URL = "https://github.com/nbtiantian123/clip-upload/releases/download/v0.1.5/clip-upload-native.dll";
  const DLL_SHA256 = "528af66689a6bd98a42d1aafb926d8ffb738d503d697c3c01e20837003363d1c";

  // The clip footer the native side appends in flight: "uuid" + the
  // hardcoded 16-byte UUID + "{}" = 22 bytes, exactly what Discord's
  // updateClipMetadata(path, "{}") appends. JS only needs the length,
  // to declare the true file_size when requesting the upload slot.
  const FOOTER_BYTES = 22;
  const CLIP_SIZE_LIMIT = 100 * 1024 * 1024; // clips get a 100 MiB default limit
  // A real clip's footer carries a JPEG thumbnail data URI; diagnostic
  // round 4 tests whether the server requires it. 320x180 test frame.
  const DIAG_THUMBNAIL = "data:image/jpeg;base64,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";

  let nativeLib = null;
  let busy = false;
  // The composer button's ctx.channelId is sometimes null on desktop
  // (hit on-client 2027-01-02), so remember the last channel seen from
  // history loads and message sends as a fallback, like anon-names.
  let lastChannelId = null;
  // Recent channels (newest first), persisted so detection survives a
  // plugin reload / Discord restart instead of starting from nothing.
  let recentChannels = [];
  try {
    const saved = phoenix.storage && phoenix.storage.get("recentChannels");
    if (Array.isArray(saved)) {
      recentChannels = saved.filter((c) => c && /^\d+$/.test(String(c.id)));
      if (recentChannels.length) lastChannelId = String(recentChannels[0].id);
    }
  } catch (e) { /* storage unavailable: memory-only fallback */ }

  function noteChannel(id, source) {
    if (typeof id !== "string" || !/^\d+$/.test(id)) return;
    if (id !== lastChannelId) log("noted channel " + id + " via " + (source || "?"));
    lastChannelId = id;
    const prev = recentChannels.find((c) => String(c.id) === id);
    recentChannels = [{ id, at: Date.now(), name: prev && prev.name }]
      .concat(recentChannels.filter((c) => String(c.id) !== id))
      .slice(0, 12);
    try {
      if (phoenix.storage) phoenix.storage.set("recentChannels", recentChannels);
    } catch (e) { /* persistence is best-effort */ }
  }

  // The channel id hides under different keys depending on the hook.
  function channelIdFrom(ctx) {
    if (!ctx) return null;
    const id = ctx.channelId || ctx.channel_id ||
      (ctx.channel && ctx.channel.id) || null;
    return typeof id === "string" && /^\d+$/.test(id) ? id : null;
  }

  // Human-readable "Guild #channel" / "私訊：name" for the picker; IDs
  // alone are useless for telling channels apart. Cached in storage.
  const guildNames = {};
  async function resolveChannelName(id) {
    const cached = recentChannels.find((c) => String(c.id) === id);
    if (cached && cached.name) return cached.name;
    try {
      const res = await phoenix.discord.get("/channels/" + id);
      if (!res.ok) return null;
      const ch = res.json() || {};
      let name = null;
      if (ch.guild_id) {
        let guild = guildNames[ch.guild_id];
        if (!guild) {
          const g = await phoenix.discord.get("/guilds/" + ch.guild_id);
          guild = g.ok ? (g.json() || {}).name : null;
          if (guild) guildNames[ch.guild_id] = guild;
        }
        name = (guild ? guild + " " : "") + "#" + (ch.name || id);
      } else if (Array.isArray(ch.recipients) && ch.recipients.length) {
        name = "私訊：" + ch.recipients
          .map((u) => u.global_name || u.username || u.id).join("、");
      } else if (ch.name) {
        name = ch.name;
      }
      if (name) {
        const entry = recentChannels.find((c) => String(c.id) === id);
        if (entry) {
          entry.name = name;
          try { phoenix.storage.set("recentChannels", recentChannels); } catch (e) {}
        }
      }
      return name;
    } catch (e) {
      log("channel name lookup failed for " + id + ": " + (e && e.message));
      return null;
    }
  }

  function log(msg) {
    try { phoenix.log.info("clip-upload: " + msg); } catch (e) { /* logger must not kill the flow */ }
  }
  function logError(msg) {
    try { phoenix.log.error("clip-upload: " + msg); } catch (e) { /* see log() */ }
  }
  function toast(msg) {
    try { phoenix.ui.toast(msg); } catch (e) { logError("toast failed: " + (e && e.message)); }
  }
  // Long output goes to a local message (only this device sees it), never
  // through a toast. Chunked at 1500 chars.
  function localNote(channelId, text) {
    if (!channelId) return;
    try {
      for (let i = 0; i < text.length; i += 1500) {
        phoenix.messages.addLocal(channelId, text.slice(i, i + 1500), { author: "clip-upload" });
      }
    } catch (e) { logError("addLocal failed: " + (e && e.message)); }
  }

  const settings = phoenix.settings.define({
    title: {
      type: "text", title: "Clip 標題",
      description: "留空 = 用檔名（不含 .mp4）",
      default: "",
    },
    applicationId: {
      type: "text", title: "Application ID（遊戲/應用）",
      description: "Clip 所屬遊戲/應用的 ID（17-20 位數字），可留空。開發者模式下右鍵正在玩的遊戲活動可複製；選到真 Clip 檔時會自動帶入（此欄位優先）",
      default: "",
    },
    message: {
      type: "text", title: "訊息文字",
      description: "和 Clip 一起送出的文字，可留空",
      default: "",
    },
    participants: {
      type: "text", title: "參與者 ID",
      description: "使用者 ID，以空白或逗號分隔，最多 100 個；留空 = 無參與者。選到真 Clip 檔時會自動帶入檔案內的名單（此欄位優先）",
      default: "",
    },
    manualChannelId: {
      type: "text", title: "目標頻道 ID（手動）",
      description: "偵測不到頻道時的保底：填頻道 ID（開發者模式右鍵頻道複製），會出現在選擇清單最上方",
      default: "",
    },
    uploadFilename: {
      type: "text", title: "上傳檔名",
      description: "留空 = 原檔名。填 clip.mp4 可用短檔名上傳（原始檔案不改名）",
      default: "",
    },
    spoiler: { type: "switch", title: "劇透（spoiler）", default: false },
    remix: { type: "switch", title: "Remix", default: false },
  });

  function str(v) { return typeof v === "string" ? v : v == null ? "" : String(v); }

  // ---- pure helpers (unit-tested in tests/) ----

  // Snowflake-shaped id for the upload slot, like the client generates.
  function slotId(nowMs, rand) {
    const ms = BigInt(Math.max(0, Math.floor(nowMs) - 1420070400000));
    const inc = BigInt(Math.floor(rand * 4096) & 0xfff);
    return String((ms << 22n) | inc);
  }

  function parseParticipants(text) {
    const ids = str(text).split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    const seen = new Set();
    const out = [];
    for (const id of ids) {
      if (!/^\d{17,20}$/.test(id)) return { ok: false, bad: id };
      if (!seen.has(id)) { seen.add(id); out.push(id); }
    }
    if (out.length > 100) return { ok: false, bad: "超過 100 個" };
    return { ok: true, ids: out };
  }

  function validApplicationId(text) {
    const id = str(text).trim();
    if (!id) return { ok: true, id: null };
    if (!/^\d{17,20}$/.test(id)) return { ok: false, bad: id };
    return { ok: true, id };
  }

  function titleFromFilename(filename) {
    return str(filename).replace(/\.[^.]+$/, "") || "Untitled Clip";
  }

  // The clip fields shared by the upload-slot request and the message
  // POST, following the gist's payload shape field for field.
  function clipFields(opts) {
    const fields = {
      is_clip: true,
      is_spoiler: !!opts.spoiler,
      is_remix: !!opts.remix,
      is_thumbnail: false,
      clip_created_at: opts.createdAt,
      clip_participant_ids: opts.participantIds,
      title: opts.title,
    };
    // Omit when empty rather than sending null (Equicord ClipUpload sends
    // undefined, which drops out of the JSON; explicit null is unproven).
    if (opts.applicationId) fields.application_id = opts.applicationId;
    return fields;
  }

  function buildSlotBody(opts) {
    return {
      content: opts.message,
      files: [Object.assign({
        filename: opts.filename,
        file_size: opts.totalSize,
        id: "0",
      }, opts.clip === false ? {} : clipFields(opts), {
        original_content_type: "video/mp4",
      })],
    };
  }

  function buildMessageBody(opts) {
    return {
      content: opts.message,
      nonce: opts.nonce,
      channel_id: opts.channelId,
      sticker_ids: [],
      type: 0,
      attachments: [Object.assign({
        id: "0",
        filesize: opts.totalSize,
        filename: opts.filename,
        uploaded_filename: opts.uploadedFilename,
      }, opts.clip === false ? {} : clipFields(opts))],
    };
  }

  function formatBytes(n) {
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  // ---- flow ----

  async function loadNative() {
    if (nativeLib !== null) return nativeLib;
    if (!DLL_URL || !DLL_SHA256) {
      throw new Error("DLL 尚未託管：先把 DLL 上傳到 https 位置並填入插件開頭的 DLL_URL / DLL_SHA256");
    }
    log("loading native library");
    nativeLib = await phoenix.native.load(DLL_URL, DLL_SHA256);
    log("native library loaded, id=" + nativeLib);
    return nativeLib;
  }

  function nativeCall(lib, name, payload) {
    const reply = phoenix.native.call(lib, name, JSON.stringify(payload || {}));
    log(name + " reply " + reply);
    return JSON.parse(reply || "{}");
  }

  async function uploadClip(ctx) {
    const ctxChannelId = channelIdFrom(ctx);
    if (ctxChannelId) noteChannel(ctxChannelId, "composer");
    // Always let the user pick the target from a list: detection is
    // unreliable on desktop, and a remembered channel might not be where
    // they want the clip. Detected channel first, then recent ones.
    if (!ctxChannelId) {
      log("composer ctx has no channelId (keys: " +
        (ctx ? Object.keys(ctx).join(",") : "no ctx") + ")");
    }
    // Default = the channel the user is currently in: composer ctx if
    // it carries one, else the most recently noted channel (history
    // load / typing / send hooks fire in the open channel). It is
    // still an explicit pick from the list, never a silent upload.
    const currentId = ctxChannelId || lastChannelId;
    const candidates = [];
    if (currentId) {
      candidates.push({ id: currentId, label: "目前所在：頻道 " + currentId });
    }
    const manualId = str(settings.manualChannelId).trim();
    if (/^\d{17,20}$/.test(manualId) && manualId !== currentId) {
      candidates.push({ id: manualId, label: "手動設定：頻道 " + manualId });
    }
    for (const c of recentChannels) {
      const id = String(c.id);
      if (id !== currentId && id !== manualId) {
        candidates.push({ id, label: "最近：頻道 " + id });
      }
    }
    if (!candidates.length) {
      toast("讀不到目前頻道：切換一次頻道、在頻道打幾個字，或在插件設定填目標頻道 ID");
      log("no channel detected and none remembered, abort");
      return;
    }
    await Promise.all(candidates.map(async (c) => {
      const name = await resolveChannelName(c.id);
      if (name) c.label = c.label.replace(/頻道 \d+$/, name);
      c.name = name;
    }));
    const pick = await phoenix.ui.choose({
      title: "選擇目標頻道",
      message: "藍色按鈕是目前所在頻道，確認 Clip 要送到哪裡：",
      options: candidates.map((c) => c.label).concat(["取消"]),
    });
    if (pick < 0 || pick >= candidates.length) {
      log("channel pick cancelled");
      return;
    }
    const channelId = candidates[pick].id;
    const channelSource = candidates[pick].label.indexOf("目前所在") === 0
      ? (ctxChannelId ? "按鈕偵測" : "最近開啟推定") : "手動選擇";
    const channelName = candidates[pick].name || null;
    noteChannel(channelId, "picker");
    log("target channel " + channelId + " (" + channelSource + ")");
    if (!phoenix.native) {
      toast("native 權限還沒接受：重新啟用插件並在警告對話框按接受");
      log("phoenix.native missing (not accepted yet)");
      return;
    }

    const lib = await loadNative();
    const picked = nativeCall(lib, "pick_clip_file", {});
    if (!picked.ok) {
      if (picked.cancelled) { log("file pick cancelled"); return; }
      throw new Error("選檔失敗：" + (picked.error || "unknown"));
    }
    log("picked " + picked.filename + " (" + picked.size + " bytes, brand=" +
      picked.brand + ", codecs=" + (picked.codecs || []).join("/") +
      ", hasClipFooter=" + picked.hasClipFooter + ")");

    if (!picked.isMp4) {
      toast("這不是 MP4 檔（檔頭沒有 ftyp），Clip 只接受 MP4");
      log("not an mp4, abort");
      return;
    }
    if (!/\.mp4$/i.test(picked.filename)) {
      toast("檔名不是 .mp4，Clip 只接受 MP4");
      log("filename not .mp4, abort");
      return;
    }

    // Settings win; a real clip file's own metadata fills the gaps.
    const footerMeta = picked.footerMetadata || {};
    const participantsText = str(settings.participants).trim() ||
      (Array.isArray(footerMeta.users) ? footerMeta.users.join(" ") : "");
    const participants = parseParticipants(participantsText);
    if (!participants.ok) {
      toast("參與者 ID 格式不對：" + participants.bad);
      log("bad participant id, abort");
      return;
    }
    const app = validApplicationId(
      str(settings.applicationId).trim() || str(footerMeta.applicationId));
    if (!app.ok) {
      toast("Application ID 格式不對：" + app.bad);
      log("bad application id, abort");
      return;
    }
    const title = str(settings.title).trim() ||
      str(footerMeta.applicationName).trim() ||
      titleFromFilename(picked.filename);
    const message = str(settings.message);
    const uploadFilename = str(settings.uploadFilename).trim() || picked.filename;
    if (!/\.mp4$/i.test(uploadFilename)) {
      toast("上傳檔名不是 .mp4");
      log("upload filename not .mp4, abort");
      return;
    }
    const appendBytes = picked.hasClipFooter ? 0 : FOOTER_BYTES;
    const totalSize = picked.size + appendBytes;
    const codecs = picked.codecs || [];
    const hasAvc = codecs.indexOf("avc1") !== -1;

    const lines = [
      "檔案：" + picked.filename + "（" + formatBytes(picked.size) +
        (picked.width ? "，" + picked.width + "×" + picked.height : "") +
        (picked.durationSecs ? "，" + Math.round(picked.durationSecs) + " 秒" : "") + "）",
      "編碼：" + (codecs.join(" / ") || "未知") +
        (hasAvc ? "" : "（非 H.264，Discord 可能回 50174 Not a valid clip；HEVC 等格式建議先用 ffmpeg 重編 H.264 High + AAC + faststart）"),
      picked.hasClipFooter
        ? "Clip metadata：檔案已內含，原樣上傳"
        : "Clip metadata：上傳時附加（原始檔案不會被修改）",
      ...(footerMeta._raw ? ["footer 原文：" + footerMeta._raw] : []),
      "標題：" + title + (uploadFilename !== picked.filename
        ? "；上傳檔名：" + uploadFilename : ""),
      "參與者：" + participants.ids.length + " 人" +
        (app.id ? "；Application ID：" + app.id : "") +
        (settings.spoiler ? "；劇透" : "") + (settings.remix ? "；Remix" : ""),
    ];
    if (totalSize > CLIP_SIZE_LIMIT) {
      lines.push("注意：超過 Clip 的 100 MiB 預設上限，可能被拒絕");
    }
    lines.push("選「診斷模式」會依序試 footer (1) v6+length+縮圖 (2) v6+length (3) v6，成功就停，會在頻道留下測試訊息。");
    lines.push("目標頻道：" + (channelName ? channelName + "（" + channelId + "）" : channelId) +
      "（" + channelSource + "）");

    const choice = await phoenix.ui.choose({
      title: "以 Clip 上傳",
      message: lines.join("\n"),
      options: ["上傳", "診斷模式（三步對照）", "取消"],
    });
    if (choice !== 0 && choice !== 1) { log("confirm cancelled"); return; }
    const diagnostic = choice === 1;
    if (diagnostic && picked.hasClipFooter) {
      // Diagnostic variants only apply to files without a footer; a
      // stamped/real clip uploads as-is and proves nothing.
      toast("診斷要用沒有內含 footer 的檔案（例如 clip-test-720p.mp4）");
      log("diagnostic on already-stamped file, abort");
      return;
    }

    const opts = {
      filename: uploadFilename,
      totalSize,
      nonce: slotId(Date.now(), Math.random()),
      channelId,
      message,
      title,
      participantIds: participants.ids,
      applicationId: app.id,
      spoiler: !!settings.spoiler,
      remix: !!settings.remix,
      createdAt: new Date().toISOString(),
    };

    // One slot + PUT + message attempt. Returns {ok, status, body, sent}
    // instead of throwing on an HTTP failure, so diagnostic mode can run
    // several attempts and report each.
    async function attempt(label, attemptOpts, appendFooter, footerJson) {
      const o = Object.assign({}, attemptOpts, {
        nonce: slotId(Date.now(), Math.random()),
        createdAt: new Date().toISOString(),
      });
      log("attempt " + label + ": requesting upload slot, file_size=" + o.totalSize +
        " filename=" + o.filename + " clip=" + (o.clip !== false) +
        " participants=" + o.participantIds.length +
        " applicationId=" + (o.applicationId || "(none)") + " spoiler=" + !!o.spoiler);
      const slotRes = await phoenix.discord.post(
        "/channels/" + channelId + "/attachments", buildSlotBody(o));
      if (!slotRes.ok) {
        return { ok: false, stage: "上傳槽", status: slotRes.status, body: await safeText(slotRes) };
      }
      const slot = ((slotRes.json() || {}).attachments || [])[0];
      if (!slot || !slot.upload_url || !slot.upload_filename) {
        return { ok: false, stage: "上傳槽", status: slotRes.status, body: "回應格式不符" };
      }
      const uploaded = nativeCall(lib, "upload_clip", {
        path: picked.path,
        uploadUrl: slot.upload_url,
        appendFooter,
        footerJson: footerJson || undefined,
      });
      if (!uploaded.ok) {
        return { ok: false, stage: "檔案 PUT", status: 0, body: uploaded.error || "unknown" };
      }
      log("attempt " + label + ": upload done, HTTP " + uploaded.status +
        ", bytesSent=" + uploaded.bytesSent);
      const msgRes = await phoenix.discord.post(
        "/channels/" + channelId + "/messages",
        buildMessageBody(Object.assign({}, o, {
          uploadedFilename: slot.upload_filename,
        })));
      if (!msgRes.ok) {
        const body = await safeText(msgRes);
        logError("attempt " + label + ": message POST failed HTTP " + msgRes.status + " body=" + body);
        return { ok: false, stage: "訊息 POST", status: msgRes.status, body };
      }
      return { ok: true, status: msgRes.status, sent: msgRes.json() || {} };
    }

    function reportSuccess(sent) {
      const att = (sent.attachments || [])[0] || {};
      log("done message=" + sent.id + " attachment=" + att.id +
        " flags=" + att.flags + " title=" + att.title +
        " clip_created_at=" + att.clip_created_at +
        " participants=" + ((att.clip_participants || []).length));
      localNote(channelId,
        "Clip 已送出。message=" + sent.id + "，attachment=" + att.id +
        "，flags=" + att.flags + "（1 = IS_CLIP）" +
        "，title=" + (att.title || "—") +
        "，clip_created_at=" + (att.clip_created_at || "—") +
        "，參與者=" + ((att.clip_participants || []).length) + " 人" +
        (att.application ? "，application=" + (att.application.name || att.application.id) : ""));
      toast("Clip 已送出：" + title);
    }

    if (!diagnostic) {
      const result = await attempt("clip", opts, appendBytes > 0);
      if (!result.ok) {
        localNote(channelId,
          "Clip 上傳失敗（" + result.stage + "，HTTP " + result.status + "）：\n" + result.body +
          "\n檔案已上傳到 Discord 的暫存區但沒有掛上訊息，不會出現在頻道。" +
          (result.body.indexOf("50174") !== -1
            ? "\n50174 Not a valid clip：伺服器不認這個檔是 Clip。先確認編碼是 H.264（avc1）+ AAC，必要時 ffmpeg 重編後再試。"
            : ""));
        toast("Clip 上傳失敗（HTTP " + result.status + "），細節在頻道的本機訊息");
        return;
      }
      reportSuccess(result.sent);
      return;
    }

    // Diagnostic mode: isolate which variable the server rejects.
    // Self ID comes from the control message's author (me() returned null
    // on-client), so step 4 needs no extra permission.
    const shortOpts = Object.assign({}, opts, {
      filename: "clip.mp4", title: "Clip", spoiler: false, remix: false,
    });
    const report = ["診斷模式結果（檔案 " + picked.filename + "，" +
      formatBytes(picked.size) + "，" + (codecs.join("/") || "未知編碼") + "）："];
    let myId = null;
    try {
      const me = phoenix.discord.me ? await phoenix.discord.me() : null;
      if (me && me.id) myId = String(me.id);
    } catch (e) { log("me() failed: " + (e && e.message)); }
    if (!myId) {
      try {
        const res = await phoenix.discord.get("/users/@me");
        if (res.ok && res.json() && res.json().id) myId = String(res.json().id);
      } catch (e) { log("users/@me failed: " + (e && e.message)); }
    }
    log("diagnostic myId=" + (myId || "(unknown)"));

    async function runAttempt(label, attemptOpts, appendFooter, footerJson) {
      const result = await attempt(label, attemptOpts, appendFooter, footerJson);
      if (result.ok) {
        const att = (result.sent.attachments || [])[0] || {};
        report.push(label + "：成功（message=" + result.sent.id +
          "，flags=" + att.flags + "）");
        if (!myId && result.sent.author && result.sent.author.id) {
          myId = String(result.sent.author.id);
        }
      } else {
        report.push(label + "：失敗（" + result.stage + " HTTP " + result.status +
          "）" + result.body);
      }
      return result;
    }

    // Real footer (2027-01-02 screenshot): {"id":uuid,"version":6,
    // "applicationName":...,"applicationId":...,"users":[...],
    // "length":59289.0,"thumbnail":"data:image/jpeg;base64,..."}.
    // Ours lacked version 6, length, and thumbnail. Test each.
    const diagAppId = app.id || "401518684763586560"; // League of Legends
    const fullOpts = Object.assign({}, shortOpts, {
      title: "League of Legends",
      applicationId: diagAppId,
      participantIds: myId ? [myId] : participants.ids,
    });
    const baseFooter = {
      id: "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16);
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      }),
      version: 6,
      applicationName: "League of Legends",
      applicationId: diagAppId,
      users: fullOpts.participantIds,
    };
    const lengthMs = Math.round((picked.durationSecs || 0) * 1000);
    const variants = [
      ["1 footer v6+length+thumbnail",
        Object.assign({}, baseFooter, { length: lengthMs, thumbnail: DIAG_THUMBNAIL })],
      ["2 footer v6+length",
        Object.assign({}, baseFooter, { length: lengthMs })],
      ["3 footer v6",
        Object.assign({}, baseFooter)],
    ];
    for (const [label, footer] of variants) {
      const footerJson = JSON.stringify(footer);
      const step = await runAttempt(label,
        Object.assign({}, fullOpts, {
          totalSize: picked.size + 20 + footerJson.length,
        }), appendBytes > 0, footerJson);
      if (step.ok) {
        localNote(channelId, report.join("\n"));
        reportSuccess(step.sent);
        return;
      }
    }
    localNote(channelId, report.join("\n"));
    toast("診斷完成，結果在頻道的本機訊息");
  }

  async function safeText(res) {
    try {
      const t = typeof res.text === "function" ? res.text() : res.text;
      return str(t).slice(0, 800);
    } catch (e) {
      return "";
    }
  }

  const CLIP_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">'
    + '<path d="M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm6 4.5v7l6-3.5-6-3.5z"/>'
    + '</svg>';

  // Remember the open channel: history loads (GET /channels/{id}/messages)
  // fire on every channel switch, and sends carry the channel in ctx.
  // onResponse is gated by discord-write, which this plugin already has.
  if (typeof phoenix !== "undefined" && phoenix.discord && phoenix.discord.onResponse) {
    try {
      phoenix.discord.onResponse(
        { method: "GET", pathPrefix: "/channels/" },
        (res) => {
          try {
            const m = res && res.path && res.path.match(/^\/channels\/(\d+)\//);
            if (m) noteChannel(m[1], "history");
          } catch (e) { /* never disturb the client's own traffic */ }
        }
      );
      log("channel history hook registered");
    } catch (e) {
      logError("onResponse registration failed: " + (e && e.message));
    }
  }
  // Typing and message sends are strong "this channel is open" signals,
  // and fire even when history is already cached (no GET to observe).
  if (typeof phoenix !== "undefined" && phoenix.discord && phoenix.discord.onRequest) {
    try {
      phoenix.discord.onRequest(
        { method: "POST", pathPrefix: "/channels/" },
        (req) => {
          try {
            const m = req && req.path &&
              req.path.match(/^\/channels\/(\d+)\/(typing|messages)(\/|$)/);
            if (m) noteChannel(m[1], req.path.indexOf("/ack") !== -1 ? "ack" : m[2]);
          } catch (e) { /* observe only */ }
          return undefined;
        }
      );
      log("channel typing/send hook registered");
    } catch (e) {
      logError("onRequest registration failed: " + (e && e.message));
    }
  }
  if (typeof phoenix !== "undefined" && phoenix.messages && phoenix.messages.onSend) {
    try {
      phoenix.messages.onSend((text, ctx) => {
        try { noteChannel(channelIdFrom(ctx), "send"); } catch (e) { /* observe only */ }
      });
    } catch (e) {
      logError("onSend registration failed: " + (e && e.message));
    }
  }

  if (typeof phoenix !== "undefined" && phoenix.ui && phoenix.ui.addComposerButton) {
    try {
      phoenix.ui.addComposerButton({
        icon: CLIP_SVG,
        label: "以 Clip 上傳 MP4",
        onPress: (ctx) => {
          if (busy) { toast("Clip 上傳進行中，等它完成"); return; }
          busy = true;
          uploadClip(ctx)
            .catch((e) => {
              logError(String((e && e.message) || e));
              toast("Clip 上傳失敗，看 console 的 clip-upload log");
            })
            .then(() => { busy = false; });
        },
      });
      log("loaded");
    } catch (e) {
      logError("addComposerButton failed: " + (e && e.message));
    }
  }

  // Node mock tests only; undefined in QuickJS.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      slotId, parseParticipants, validApplicationId, titleFromFilename,
      clipFields, buildSlotBody, buildMessageBody, formatBytes,
      uploadClip, noteChannel, FOOTER_BYTES,
    };
  }
})();
