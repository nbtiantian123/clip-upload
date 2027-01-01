// @name clip-upload
// @description Upload a local MP4 as a Discord Clip: composer button, pick a file, confirm, and it is sent with the Clip presentation (title, participants, Remix) instead of as a plain video attachment. Desktop Windows only (native library).
// @version 0.1.15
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
    lines.push("選「診斷模式」會依序試 (1) Clip 全套欄位（標題+Application ID+自己為參與者）(2) 再加完整 footer metadata，成功就停，會在頻道留下測試訊息。");
    lines.push("目標頻道：" + (channelName ? channelName + "（" + channelId + "）" : channelId) +
      "（" + channelSource + "）");

    const choice = await phoenix.ui.choose({
      title: "以 Clip 上傳",
      message: lines.join("\n"),
      options: ["上傳", "診斷模式（兩步對照）", "取消"],
    });
    if (choice !== 0 && choice !== 1) { log("confirm cancelled"); return; }
    const diagnostic = choice === 1;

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

    // Rounds 1-2 excluded pipeline, spoiler, names, empty participants
    // alone, application_id alone, and footer metadata alone. A real
    // library clip uploaded fine carrying title + application +
    // participants together, which no synthetic attempt has combined.
    const diagAppId = app.id || "401518684763586560"; // League of Legends
    const fullOpts = Object.assign({}, shortOpts, {
      title: "League of Legends",
      applicationId: diagAppId,
      participantIds: myId ? [myId] : participants.ids,
    });
    const footerJson = JSON.stringify({
      id: "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16);
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      }),
      applicationId: diagAppId,
      applicationName: "League of Legends",
      users: fullOpts.participantIds,
      version: 1,
    });
    const footerTotal = picked.size + 20 + footerJson.length;
    const step1 = await runAttempt("1 Clip 全套欄位（標題+Application ID+自己為參與者）",
      fullOpts, appendBytes > 0);
    if (!step1.ok) {
      const step2 = await runAttempt("2 Clip 全套欄位 + 完整 footer metadata",
        Object.assign({}, fullOpts, { totalSize: footerTotal }),
        appendBytes > 0, footerJson);
      if (step2.ok) { localNote(channelId, report.join("\n")); reportSuccess(step2.sent); return; }
    } else { localNote(channelId, report.join("\n")); reportSuccess(step1.sent); return; }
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
