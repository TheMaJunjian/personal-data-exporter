// Generated Gonglun viewer adapter; source and compatibility metadata: adapters/gonglun/manifest.json.

// frontend/src/types/index.ts
var CLEAN_MESSAGE_TYPES = [
  ["TEXT", "\u6587\u672C"],
  ["CLASSIFY", "\u5206\u7C7B"],
  ["SUMMARY", "\u603B\u7ED3"],
  ["PROPOSAL", "\u63D0\u6848"],
  ["DELEGATION", "\u59D4\u6258"],
  ["CODE_CHANGE", "\u4EE3\u7801"],
  ["OPERATIONS", "\u8FD0\u8425"],
  ["ANNOTATION", "\u6CE8\u91CA"],
  ["REFERENCE", "\u5F15\u7528"],
  ["REPLY", "\u56DE\u590D"],
  ["NOTIFY", "\u901A\u77E5"],
  ["AGREE", "\u8D5E\u540C"],
  ["DISAGREE", "\u53CD\u5BF9"],
  ["CORRECT", "\u66F4\u6B63"],
  ["MERGE", "\u5F52\u5E76"],
  ["ARRANGE", "\u6392\u5217"],
  ["JOIN", "\u52A0\u5165"],
  ["RECOMMEND", "\u63A8\u8350"],
  ["ARCHIVE", "\u51B7\u85CF"],
  ["TAG", "\u6807\u6CE8"],
  ["ATTENTION", "\u5173\u6CE8"],
  ["BLOCK", "\u62C9\u9ED1"],
  ["ROUND", "\u7ED3\u7B97"],
  ["ROUND_RESULT", "\u7ED3\u7B97\u7ED3\u679C"]
];

// frontend/src/pages/workbench/model/homeFilter.ts
function isHomeFilterMode(value) {
  if (value === null || ["read-self", "read-related", "unread-related", "unread-other"].includes(String(value))) return true;
  if (!value || typeof value !== "object") return false;
  const item = value;
  return ["all", "self", "related", "following"].includes(item.scope) && ["all", "pending", "confirmed"].includes(item.status);
}

// packages/core/src/body-versions.ts
var referenceVersion = (context) => context && "version" in context ? context.version : void 0;
function bodyVersion(messageId, revision = 1, corrections = []) {
  const unique = /* @__PURE__ */ new Map();
  for (const correction of corrections) {
    const previous = unique.get(correction.messageId);
    if (previous && (previous.revision !== correction.revision || previous.kind !== correction.kind)) throw new Error("\u66F4\u6B63\u7248\u672C\u91CD\u590D\u4E14\u4E0D\u4E00\u81F4");
    unique.set(correction.messageId, { ...correction });
  }
  return { format: 2, messageId, revision, corrections: [...unique.values()].sort((a, b) => a.messageId.localeCompare(b.messageId)) };
}
function bodyVersionKey(version) {
  const value = bodyVersion(version.messageId, version.revision, version.corrections);
  return `body:2:${JSON.stringify([value.messageId, value.revision, value.corrections.map((c) => [c.messageId, c.revision, c.kind])])}`;
}
var meaningVersion = (version) => bodyVersion(version.messageId, version.revision, version.corrections.filter((c) => c.kind === "MEANING"));
var meaningVersionKey = (version) => bodyVersionKey(meaningVersion(version)).replace(/^body:/, "meaning:");
function contextKey(context) {
  return context.kind === "BODY" ? bodyVersionKey(context.version) : context.kind === "MEANING" ? meaningVersionKey(context.version) : context.kind;
}
var readable = (part) => part.type === "text" ? part.text : part.type === "code" ? part.source : part.type === "web" ? part.excerpt || part.url : void 0;
var text = (message) => message.parts.flatMap((part) => {
  const value = readable(part);
  return value === void 0 ? [] : [value];
}).join("\n");
function materializeBodyVersion(version, resolve) {
  const normalized = bodyVersion(version.messageId, version.revision, version.corrections), base = resolve(normalized.messageId, normalized.revision);
  if (!base || base.revision !== normalized.revision) throw new Error("\u6B63\u6587\u57FA\u7840\u7248\u672C\u4E0D\u5B58\u5728");
  const before = text(base), changes = [];
  for (const entry of normalized.corrections) {
    const correction = resolve(entry.messageId, entry.revision);
    if (!correction || correction.revision !== entry.revision) throw new Error("\u66F4\u6B63\u7248\u672C\u4E0D\u5B58\u5728");
    const data = Object.assign({}, ...correction.parts.flatMap((part) => part.type === "data" && part.value && typeof part.value === "object" && !Array.isArray(part.value) ? [part.value] : []));
    const relation = correction.parts.find((part) => part.type === "relation" && part.relation === "correct");
    const targets = relation?.type === "relation" ? relation.roles.target : void 0;
    const target = targets?.[0]?.reference;
    const after = correction.parts.find((part) => part.id === "corrected-body" && part.type === "text");
    if (targets?.length !== 1 || !target || target.messageId !== base.id || target.revision !== base.revision || !target.partId || target.memberId || data.localCorrectionApplicable === false || data.correctionKind === "WIDTH" || (data.correctionKind ?? "TEXT") !== entry.kind || after?.type !== "text" || data.correctionBeforeContent !== before) throw new Error("\u66F4\u6B63\u4E0D\u5C5E\u4E8E\u8BE5\u6B63\u6587\u57FA\u7840\u7248\u672C");
    let offset = 0, found = false;
    for (const part of base.parts) {
      const value = readable(part);
      if (value === void 0) continue;
      if (part.id === target.partId) {
        const { start, end } = target.range ?? { start: 0, end: value.length };
        if (start < 0 || end < start || end > value.length || target.path?.some((key2) => !["text", "source", "excerpt"].includes(String(key2)))) throw new Error("\u66F4\u6B63\u5730\u5740\u4E0D\u5339\u914D");
        const prefix = before.slice(0, offset + start), suffix = before.slice(offset + end);
        if (!after.text.startsWith(prefix) || !after.text.endsWith(suffix) || after.text.length < prefix.length + suffix.length) throw new Error("\u66F4\u6B63\u8303\u56F4\u4E0E\u6B63\u6587\u4E0D\u4E00\u81F4");
        const change = { partId: part.id, start, end, replacement: after.text.slice(prefix.length, after.text.length - suffix.length) };
        if (changes.some((other) => other.partId === change.partId && (change.start < other.end && change.end > other.start || change.start === other.start && change.end === other.end))) throw new Error("\u6B63\u6587\u66F4\u6B63\u76F8\u4E92\u51B2\u7A81");
        changes.push(change);
        found = true;
        break;
      }
      offset += value.length + 1;
    }
    if (!found) throw new Error("\u66F4\u6B63\u90E8\u4EF6\u4E0D\u5B58\u5728");
  }
  return { ...base, parts: base.parts.map((part) => {
    let value = readable(part);
    if (value === void 0) return part;
    for (const change of changes.filter((change2) => change2.partId === part.id).sort((a, b) => b.start - a.start)) value = value.slice(0, change.start) + change.replacement + value.slice(change.end);
    return part.type === "text" ? { ...part, text: value } : part.type === "code" ? { ...part, source: value } : part.type === "web" ? { ...part, excerpt: value } : part;
  }) };
}
function scopedReferenceKey(reference, legacy) {
  const context = reference.context;
  if (!context || context.kind === "UNKNOWN" || context.kind === "MESSAGE") return JSON.stringify(legacy);
  if (context.kind === "CORRECTION") return JSON.stringify([reference.messageId, reference.revision ?? null, null, null, [], null, "CORRECTION:2"]);
  return JSON.stringify([...legacy, contextKey(context)]);
}

// packages/core/src/model.ts
function relations(message) {
  return message.parts.filter((p) => p.type === "relation");
}
function referenceKey(reference) {
  return scopedReferenceKey(reference, [reference.messageId, reference.revision ?? null, reference.partId ?? null, reference.memberId ?? null, reference.path ?? [], reference.range ?? null]);
}
function resolveReference(reference, resolver) {
  const context = reference.context;
  let message;
  try {
    const version = referenceVersion(context);
    message = version ? materializeBodyVersion(version, resolver) : resolver(reference.messageId, reference.revision);
  } catch {
    return void 0;
  }
  if (!message || reference.revision !== void 0 && message.revision !== reference.revision) return void 0;
  let value = reference.partId ? message.parts.find((p) => p.id === reference.partId) : message;
  if (reference.memberId) {
    const part = value;
    value = part?.type === "relation" ? Object.values(part.roles).flat().find((b) => b.id === reference.memberId) : void 0;
  }
  for (const key2 of reference.path ?? []) {
    if (["__proto__", "constructor", "prototype"].includes(String(key2))) return void 0;
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key2)) return void 0;
    value = value[key2];
  }
  if (reference.range) {
    if (typeof value === "object" && value !== null && "type" in value) {
      const part = value;
      value = part.type === "text" ? part.text : part.type === "code" ? part.source : part.type === "web" ? part.excerpt : void 0;
    }
    const { start, end } = reference.range;
    if (typeof value !== "string" || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > value.length) return void 0;
    value = value.slice(start, end);
  }
  return value;
}
function resolveStance(target, side, resolver) {
  let current = target;
  const currentSide = side;
  const seen = /* @__PURE__ */ new Set();
  const chain = [];
  for (let depth = 0; depth < 128; depth++) {
    const key2 = referenceKey(current);
    if (seen.has(key2)) throw new Error("\u7ACB\u573A\u5F15\u7528\u4E0D\u80FD\u5F62\u6210\u5FAA\u73AF");
    seen.add(key2);
    chain.push(current);
    const message = resolver(current.messageId, current.revision);
    if (!message || current.revision !== void 0 && message.revision !== current.revision || referenceVersion(current.context) || current.memberId || current.range || current.path?.length && !(current.partId && current.path.length === 1 && current.path[0] === "relation")) return { target: current, side: currentSide, chain };
    const stances = relations(message).filter((part2) => ["agree", "disagree"].includes(part2.relation) && !(part2.roles.target?.length === 1 && part2.roles.target[0]?.reference.messageId === message.id));
    const part = current.partId ? message.parts.find((p) => p.id === current.partId) : stances.length === 1 ? stances[0] : void 0;
    if (part?.type !== "relation" || !["agree", "disagree"].includes(part.relation) || part.roles.target?.length !== 1) {
      return { target: current, side: currentSide, chain };
    }
    current = part.roles.target[0].reference;
  }
  throw new Error("\u7ACB\u573A\u5F15\u7528\u94FE\u8FC7\u6DF1");
}

// packages/core/src/membership.ts
function resolveMemberships(actions, rejected, retiredParents = /* @__PURE__ */ new Set()) {
  const byId = new Map(actions.map((action) => [action.id, action]));
  const latest = /* @__PURE__ */ new Map();
  for (const action of actions) {
    const before = latest.get(action.memberId);
    if (!before || action.order > before.order || action.order === before.order && action.id > before.id)
      latest.set(action.memberId, action);
  }
  const excluded = new Set(rejected);
  for (; ; ) {
    const effective = /* @__PURE__ */ new Map();
    for (const [memberId, head] of latest) {
      let action = head;
      const seen = /* @__PURE__ */ new Set();
      while (action && !seen.has(action.id)) {
        seen.add(action.id);
        if (retiredParents.has(action.parentId) || retiredParents.has(memberId)) break;
        if (!excluded.has(action.id) && !excluded.has(action.parentId)) {
          effective.set(memberId, action);
          break;
        }
        const previous = action.previousId ? byId.get(action.previousId) : void 0;
        action = previous?.memberId === memberId ? previous : void 0;
      }
    }
    let cycle;
    const finished = /* @__PURE__ */ new Set();
    for (const start of latest.keys()) {
      const path = [], positions = /* @__PURE__ */ new Map();
      let id2 = start;
      while (id2 && !finished.has(id2)) {
        const position = positions.get(id2);
        if (position !== void 0) {
          cycle = path.slice(position);
          break;
        }
        positions.set(id2, path.length);
        path.push(id2);
        id2 = effective.get(id2)?.parentId;
      }
      if (cycle) break;
      path.forEach((id3) => finished.add(id3));
    }
    if (!cycle) return { effective, trackedMembers: new Set(latest.keys()) };
    const newest = cycle.map((id2) => effective.get(id2)).filter((action) => !!action).sort((a, b) => b.order - a.order || b.id.localeCompare(a.id))[0];
    excluded.add(newest.id);
  }
}

// packages/core/src/annotations.ts
var ANNOTATION_OPPOSITES = {
  recommend: "archive",
  archive: "recommend",
  read: "unread",
  unread: "read"
};
var ANNOTATION_TYPES = /* @__PURE__ */ new Set(["tag", "follow", "block", ...Object.keys(ANNOTATION_OPPOSITES)]);

// frontend/src/utils/zhihuCorrections.ts
var record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : null;
var correctableKinds = /* @__PURE__ */ new Set(["item", "comment", "question", "local-text", "local-organization"]);
function createIndex(data) {
  const itemsByThread = /* @__PURE__ */ new Map();
  const firstItemById = /* @__PURE__ */ new Map();
  for (const item of data.zhihu.archive.items) {
    const thread = `${item.type}:${item.id}`;
    if (!itemsByThread.has(thread)) itemsByThread.set(thread, item);
    if (!firstItemById.has(item.id)) firstItemById.set(item.id, item);
  }
  const commentsByThread = /* @__PURE__ */ new Map();
  for (const comment of data.zhihu.archive.comments) {
    let comments = commentsByThread.get(comment.threadId);
    if (!comments) {
      comments = /* @__PURE__ */ new Map();
      commentsByThread.set(comment.threadId, comments);
    }
    const id2 = comment.sourceId || comment.id;
    if (!comments.has(id2)) comments.set(id2, comment);
  }
  return {
    messages: new Map(data.messages.map((message) => [message.id, message])),
    itemsByThread,
    firstItemById,
    commentsByThread,
    definitions: new Map(data.zhihu.localOperations.messages.map((message) => [message.id, message])),
    inactive: new Set(data.zhihu.inactiveRelationIds)
  };
}
var indexes = /* @__PURE__ */ new WeakMap();
function correctionIndex(data) {
  const arrays = [data.messages, data.zhihu.archive.items, data.zhihu.archive.comments, data.zhihu.localOperations.messages, data.zhihu.inactiveRelationIds];
  const cached = indexes.get(data);
  if (cached && arrays.every((array, index2) => array === cached.arrays[index2] && array.length === cached.lengths[index2])) return cached.index;
  const index = createIndex(data);
  indexes.set(data, { arrays, lengths: arrays.map((array) => array.length), index });
  return index;
}
function correctionFingerprint(target, field, content, completeness) {
  let hash2 = 14695981039346656037n;
  for (const character of JSON.stringify([target, field, content, completeness])) hash2 = BigInt.asUintN(64, (hash2 ^ BigInt(character.codePointAt(0))) * 1099511628211n);
  return `fnv1a64:${hash2.toString(16).padStart(16, "0")}`;
}
function getZhihuCorrectableFields(data, messageId) {
  if (!correctableKinds.has(data.zhihu.byMessageId[messageId]?.kind)) return [];
  return correctableFields(data, messageId, correctionIndex(data));
}
function correctableFields(data, messageId, index) {
  const message = index.messages.get(messageId), meta = data.zhihu.byMessageId[messageId];
  if (!message || !meta || index.inactive.has(messageId)) return [];
  const field = (name, label, value, originalStatus, issue) => ({
    field: name,
    label,
    originalValue: value,
    value: meta.localCorrections?.[name]?.content ?? value,
    originalStatus,
    ...meta.localCorrections?.[name] ? { localCorrectionId: meta.localCorrections[name].id } : {},
    ...issue ? { issue } : {}
  });
  if (meta.kind === "question") return [
    field("title", "\u95EE\u9898\u6807\u9898", meta.questionTitle || "", meta.titleCompleteness || "unknown", meta.titleCompleteness === "complete" ? void 0 : meta.titleCompleteness === "partial" ? "\u539F\u7AD9\u95EE\u9898\u6807\u9898\u672A\u5B8C\u6574\u53D6\u5F97" : meta.questionTitle ? "\u539F\u7AD9\u95EE\u9898\u6807\u9898\u5B8C\u6574\u6027\u672A\u786E\u8BA4" : "\u539F\u7AD9\u95EE\u9898\u6807\u9898\u672A\u53D6\u5F97"),
    field("body", "\u95EE\u9898\u63CF\u8FF0", message.content || "", meta.descriptionCompleteness || "unknown", !meta.descriptionKnown ? "\u539F\u7AD9\u95EE\u9898\u63CF\u8FF0\u672A\u53D6\u5F97" : meta.descriptionCompleteness !== "complete" ? "\u539F\u7AD9\u95EE\u9898\u63CF\u8FF0\u5B8C\u6574\u6027\u672A\u786E\u8BA4" : void 0)
  ];
  if (meta.kind === "item" || meta.kind === "comment") {
    const threadItem = index.itemsByThread.get(meta.threadId);
    const source = meta.kind === "item" ? threadItem?.id === meta.sourceId ? threadItem : index.firstItemById.get(meta.sourceId) : index.commentsByThread.get(meta.threadId)?.get(meta.sourceId);
    const completeness = record(source?.completeness);
    const issues = Array.isArray(source?.issues) ? source.issues.flatMap((value) => {
      const entry = record(value), text2 = typeof value === "string" ? value : typeof entry?.message === "string" ? entry.message : "";
      return /正文|缺字|内容.*(?:缺|未|截断)|(?:body|content|text).*(?:partial|missing|truncat)|(?:partial|missing|truncat).*(?:body|content|text)/i.test(`${entry?.code || ""} ${text2}`) ? [text2 || "\u539F\u7AD9\u8BB0\u5F55\u6307\u51FA\u6B63\u6587\u53EF\u80FD\u4E0D\u5B8C\u6574"] : [];
    }).filter(Boolean) : [];
    const originalStatus = issues.length || completeness?.body === "partial" ? "partial" : completeness?.body === "complete" ? "complete" : "unknown";
    const issue = issues.join("\uFF1B") || (originalStatus === "partial" ? "\u539F\u7AD9\u6B63\u6587\u672A\u5B8C\u6574\u53D6\u5F97" : originalStatus === "unknown" ? "\u672A\u8BB0\u5F55\u53EF\u786E\u8BA4\u7684\u539F\u7AD9\u6B63\u6587\u5B8C\u6574\u6027" : void 0);
    return [field("body", meta.kind === "comment" ? "\u8BC4\u8BBA\u6B63\u6587" : "\u4F5C\u54C1\u6B63\u6587", message.content || "", originalStatus, issue)];
  }
  if (meta.kind === "local-text") return [field("body", "\u672C\u5730\u6587\u672C", message.content || "", "complete")];
  if (meta.kind === "local-organization") {
    const definition = index.definitions.get(messageId);
    if (message.relationType === "CLASSIFY") return [field("title", "\u5206\u7C7B\u540D\u79F0", definition?.title || definition?.content || "", "complete")];
    if (message.relationType === "SUMMARY") return [field("body", "\u603B\u7ED3\u6B63\u6587", definition?.content || "", "complete")];
  }
  return [];
}
function correctionBase(data, messageId, name) {
  const field = getZhihuCorrectableFields(data, messageId).find((candidate) => candidate.field === name);
  if (!field) throw new Error("\u8BE5\u6D88\u606F\u6CA1\u6709\u53EF\u66F4\u6B63\u7684\u6240\u9009\u6587\u5B57\u5B57\u6BB5");
  return {
    field: name,
    targetMessageId: messageId,
    baseContent: field.originalValue,
    baseStatus: field.originalStatus,
    baseFingerprint: correctionFingerprint(messageId, name, field.originalValue, field.originalStatus)
  };
}

// frontend/src/utils/layout.ts
var CARD_W = 320;

// frontend/src/utils/cardWidth.ts
var MAX_CARD_WIDTH = 2400;
var isCardWidth = (value) => typeof value === "number" && Number.isInteger(value) && value >= CARD_W && value <= MAX_CARD_WIDTH;

// frontend/src/utils/zhihuLocalModel.ts
var ORGANIZATIONS2 = /* @__PURE__ */ new Set(["CLASSIFY", "SUMMARY", "MERGE", "ARRANGE"]);
var AUTHOR = { id: "zhihu:local-editor", name: "\u672C\u5730\u6574\u7406\u8005" };
function fail(message) {
  throw new Error(message);
}
function hash(value) {
  let result = 14695981039346656037n;
  for (const character of value) result = BigInt.asUintN(64, (result ^ BigInt(character.codePointAt(0))) * 1099511628211n);
  return result.toString(16).padStart(16, "0");
}
var stanceId = (operation, target) => `zhihu:local:${encodeURIComponent(operation.id)}:${hash(target)}`;
var equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
var object = (value) => !!value && typeof value === "object" && !Array.isArray(value);
var validId = (value) => typeof value === "string" && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f]/.test(value);
var validRevision = (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
function validateZhihuLocalReferences(value, ids, label) {
  if (!Array.isArray(value) || value.length !== ids.length) fail(`${label}\u5730\u5740\u4E0E\u6D88\u606F\u7F16\u53F7\u5FC5\u987B\u9010\u9879\u5BF9\u5E94`);
  const seen = /* @__PURE__ */ new Set();
  return value.map((entry, index) => {
    if (!object(entry) || entry.messageId !== ids[index] || !validId(entry.messageId) || Object.keys(entry).some((key3) => !["messageId", "revision", "partId", "memberId", "path", "range", "context"].includes(key3))) fail(`${label}\u6D88\u606F\u5730\u5740\u65E0\u6548`);
    for (const field of ["partId", "memberId"]) if (entry[field] !== void 0 && !validId(entry[field])) fail(`${label}\u90E8\u4EF6\u7F16\u53F7\u65E0\u6548`);
    if (entry.revision !== void 0 && !validRevision(entry.revision)) fail(`${label}\u7248\u672C\u65E0\u6548`);
    if (entry.memberId !== void 0 && entry.partId === void 0) fail(`${label}\u6210\u5458\u7F3A\u5C11\u6240\u5C5E\u90E8\u4EF6`);
    if (entry.path !== void 0 && (!Array.isArray(entry.path) || entry.path.length > 64 || entry.path.some((key3) => typeof key3 !== "string" && !(typeof key3 === "number" && Number.isSafeInteger(key3) && key3 >= 0) || ["__proto__", "prototype", "constructor"].includes(String(key3))))) fail(`${label}\u5B57\u6BB5\u8DEF\u5F84\u65E0\u6548`);
    if (entry.range !== void 0 && (!object(entry.range) || Object.keys(entry.range).some((key3) => !["start", "end"].includes(key3)) || !Number.isSafeInteger(entry.range.start) || !Number.isSafeInteger(entry.range.end) || entry.range.start < 0 || entry.range.end <= entry.range.start)) fail(`${label}\u6587\u5B57\u8303\u56F4\u65E0\u6548`);
    if (entry.context !== void 0) {
      const context = entry.context;
      if (!object(context) || !["BODY", "MEANING", "MESSAGE", "CORRECTION", "ROUND", "UNKNOWN"].includes(context.kind) || Object.keys(context).some((key3) => !["kind", "version", "follow"].includes(key3)) || context.follow !== void 0 && (!["BODY", "MEANING"].includes(context.kind) || context.follow !== true)) fail(`${label}\u6B63\u6587\u8BED\u5883\u65E0\u6548`);
      const version = context.version;
      if (["BODY", "MEANING"].includes(context.kind) && version === void 0) fail(`${label}\u6B63\u6587\u8BED\u5883\u7F3A\u5C11\u7248\u672C`);
      if (version !== void 0) {
        if (!["BODY", "MEANING", "MESSAGE"].includes(context.kind) || !object(version) || version.format !== 2 || version.messageId !== entry.messageId || !validRevision(version.revision) || !Array.isArray(version.corrections) || version.corrections.length > 1e4 || Object.keys(version).some((key3) => !["format", "messageId", "revision", "corrections"].includes(key3))) fail(`${label}\u6B63\u6587\u7248\u672C\u65E0\u6548`);
        const corrections = /* @__PURE__ */ new Set();
        for (const correction of version.corrections) {
          if (!object(correction) || !validId(correction.messageId) || !validRevision(correction.revision) || !["TEXT", "MEANING"].includes(correction.kind) || corrections.has(correction.messageId) || Object.keys(correction).some((key3) => !["messageId", "revision", "kind"].includes(key3))) fail(`${label}\u6B63\u6587\u66F4\u6B63\u7248\u672C\u65E0\u6548`);
          corrections.add(correction.messageId);
        }
      }
    }
    const reference = {
      messageId: entry.messageId,
      ...entry.revision !== void 0 ? { revision: entry.revision } : {},
      ...entry.partId !== void 0 ? { partId: entry.partId } : {},
      ...entry.memberId !== void 0 ? { memberId: entry.memberId } : {},
      ...entry.path !== void 0 ? { path: [...entry.path] } : {},
      ...entry.range !== void 0 ? { range: { ...entry.range } } : {},
      ...entry.context !== void 0 ? { context: structuredClone(entry.context) } : {}
    };
    const key2 = referenceKey(reference);
    if (seen.has(key2)) fail(`${label}\u5305\u542B\u91CD\u590D\u5730\u5740`);
    seen.add(key2);
    return reference;
  });
}
function projectZhihuLocalAdditions(data, baseReplies) {
  const { localOperations: log, byMessageId: metadata } = data.zhihu;
  const byId = new Map(data.messages.map((message) => [message.id, message]));
  const relationById = new Map(data.relations.map((relation) => [relation.id, relation]));
  const available = /* @__PURE__ */ new Set([...byId.keys(), ...baseReplies.keys()]);
  const additions = new Map(log.messages.map((message) => [message.id, message]));
  const usedMessages = /* @__PURE__ */ new Set();
  const actions = [];
  const navigationParents = /* @__PURE__ */ new Map();
  for (const relation of data.relations) if (relation.payload?.sourceNavigation) {
    for (const target of relation.targetRefs) {
      const member = target.messageId || target.relationId;
      if (member && byId.has(member)) {
        const parents = navigationParents.get(member) || /* @__PURE__ */ new Set();
        parents.add(relation.id);
        navigationParents.set(member, parents);
      }
    }
  }
  const actionTimes = /* @__PURE__ */ new Map();
  const actionSequences = /* @__PURE__ */ new Map();
  let displaySequence = data.messages.length;
  const latestStances = /* @__PURE__ */ new Map();
  const correctionRecords = [];
  const inactive = () => new Set([...latestStances].flatMap(([id2, stance]) => stance.type === "DISAGREE" ? [id2] : []));
  const resolved = () => resolveMemberships(actions, inactive());
  const navigationParent = (member) => {
    const parents = [...navigationParents.get(member) || []].filter((parent) => !inactive().has(parent));
    return parents.length === 1 ? parents[0] : null;
  };
  const typeOf = (id2) => byId.get(id2)?.relationType || (baseReplies.has(id2) ? "REPLY" : null);
  const isOrganization = (id2) => ORGANIZATIONS2.has(typeOf(id2) || "");
  const resolver = (id2, revision) => {
    const message = byId.get(id2);
    return message?.parts && (revision === void 0 || revision === (message.revision ?? 1)) ? { ...message, revision: message.revision ?? 1 } : void 0;
  };
  function checkReference(reference) {
    if (!byId.has(reference.messageId) && baseReplies.has(reference.messageId) && !reference.partId && !reference.range && !reference.memberId && !reference.path?.length && !reference.context) return;
    const value = resolveReference(reference, resolver);
    if (value === void 0 || reference.range && (typeof value !== "string" || !value.length)) fail("\u672C\u5730\u8868\u6001\u5730\u5740\u7684\u7248\u672C\u3001\u90E8\u4EF6\u6216\u6587\u5B57\u8303\u56F4\u4E0D\u5B58\u5728");
  }
  function structuralTarget(reference) {
    const message = byId.get(reference.messageId);
    if (!message || !typeOf(message.id) || reference.memberId || reference.range || reference.path?.length || reference.context && !["MESSAGE", "UNKNOWN", "CORRECTION"].includes(reference.context.kind)) return null;
    if (!reference.partId) return message.id;
    const part = message.parts?.find((part2) => part2.id === reference.partId);
    return part?.type === "relation" && (ORGANIZATIONS2.has(part.relation.toUpperCase()) || ["correct", "amend"].includes(part.relation)) ? message.id : null;
  }
  function meta(id2, kind, at2, extra = {}) {
    return {
      kind,
      threadId: `local:${data.zhihu.archiveId}`,
      sourceId: id2,
      sourceUrl: null,
      authorName: AUTHOR.name,
      createdAt: at2 || null,
      createdAtText: null,
      sourceLabels: [],
      ...extra
    };
  }
  function addText(message) {
    const record2 = {
      id: message.id,
      sequence: ++displaySequence,
      revision: 1,
      kind: "TEXT",
      contentType: "TEXT",
      content: message.content,
      authorId: AUTHOR.id,
      author: AUTHOR.name,
      createdAt: message.createdAt,
      parts: [{ id: "body", type: "text", text: message.content }]
    };
    data.messages.push(record2);
    byId.set(record2.id, record2);
    metadata[record2.id] = meta(record2.id, "local-text", message.createdAt);
    available.add(record2.id);
  }
  function addRelation(input) {
    const organization = ORGANIZATIONS2.has(input.type), id2 = input.id;
    const widthCorrection = input.correctionWidth !== void 0;
    const correctionReference = input.correction ? {
      messageId: input.correction.targetMessageId,
      revision: 1,
      partId: input.correction.field === "title" ? "source-fields" : "body",
      ...input.correction.field === "title" ? { path: ["value", "title"] } : {}
    } : void 0;
    const targetRefs = input.targets.map((messageId, index) => input.targetReferences ? (() => {
      const reference = input.targetReferences[index];
      if (reference.range) {
        const text2 = resolveReference(reference, resolver);
        return { kind: "text-fragment", messageId, reference, text: text2, hash: hash(text2) };
      }
      return typeOf(messageId) ? { kind: "relation", relationId: messageId, reference } : { kind: "message", messageId, reference };
    })() : correctionReference ? { kind: "message", messageId, reference: correctionReference } : !widthCorrection && isOrganization(messageId) ? { kind: "relation", relationId: messageId } : { kind: "message", messageId });
    const references = input.targets.map((messageId, index) => ({ id: `member-${index}`, reference: input.targetReferences?.[index] || correctionReference || { messageId } }));
    const sourceReferences = input.sourceReferences || (input.sourceMessageId ? [{ messageId: input.sourceMessageId }] : []);
    const roles = input.membership ? { member: references, ...input.sourceMessageId ? { parent: [{ id: "parent", reference: { messageId: input.sourceMessageId } }] } : {} } : organization ? { members: references } : { target: references, ...sourceReferences.length ? { source: sourceReferences.map((reference, index) => ({ id: `source-${index}`, reference })) } : {} };
    const parts = [
      ...input.content !== void 0 ? [{ id: input.correction ? "corrected-body" : "body", type: "text", text: input.content }] : [],
      { id: "relation", type: "relation", relation: input.membership ? "member-of" : input.type.toLowerCase(), roles }
    ];
    if (input.type === "CLASSIFY") parts.push({ id: "source-fields", type: "data", value: { title: input.title || "" } });
    if (input.correction) parts.push({ id: "data", type: "data", value: {
      correctionKind: "TEXT",
      correctionBeforeContent: input.correction.baseContent,
      localCorrectionField: input.correction.field,
      localCorrectionApplicable: input.applicable !== false,
      baseFingerprint: input.correction.baseFingerprint
    } });
    if (input.correctionWidth !== void 0) parts.push({ id: "data", type: "data", value: { correctionKind: "WIDTH", correctionWidth: input.correctionWidth } });
    if (input.layout) parts.push({ id: "display", type: "display", relationPartId: "relation", layout: input.layout === "single-row" ? "row" : input.layout === "multi-column" ? "columns" : "flow", order: references.map((reference) => reference.id) });
    const payload = {
      source: "zhihu-local-view",
      label: input.type === "AGREE" ? "\u672C\u5730\u8D5E\u540C" : input.type === "DISAGREE" ? "\u672C\u5730\u53CD\u5BF9" : widthCorrection ? "\u672C\u5730\u5BBD\u5EA6\u8C03\u6574" : input.correction ? "\u672C\u5730\u66F4\u6B63" : "\u672C\u5730\u6574\u7406",
      ...organization ? { independentMemberships: true } : {},
      ...input.title !== void 0 ? { title: input.title } : {},
      ...input.type === "CLASSIFY" ? { separateTitle: true } : {},
      ...input.correction ? {
        correctionKind: "TEXT",
        correctionBeforeContent: input.correction.baseContent,
        correctionAfterContent: input.content,
        correctionContent: input.content,
        correctionValue: input.content,
        localCorrectionField: input.correction.field,
        localCorrectionApplicable: input.applicable !== false,
        baseFingerprint: input.correction.baseFingerprint
      } : {},
      ...widthCorrection ? { correctionKind: "WIDTH", correctionWidth: input.correctionWidth } : {},
      ...input.layout ? { targetLayout: input.layout } : {},
      ...input.membership ? { membershipHistory: input.membership } : {}
    };
    const sequence = input.sequence ?? ++displaySequence;
    const relation = {
      id: id2,
      sequence,
      revision: 1,
      parts,
      relationType: input.type,
      sourceMessageId: input.sourceMessageId,
      ...input.sourceReferences ? { sourceRefs: sourceReferences } : {},
      targetRefs,
      payload,
      createdAt: input.createdAt,
      authorId: AUTHOR.id,
      author: AUTHOR.name,
      supersededBy: input.supersededBy || null
    };
    const message = { ...relation, kind: "RELATION", contentType: "TEXT", content: input.content || "", relationPayload: payload };
    data.messages.push(message);
    data.relations.push(relation);
    byId.set(id2, message);
    relationById.set(id2, relation);
    available.add(id2);
    metadata[id2] = meta(id2, input.kind, input.createdAt, { ...input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}, targetMessageIds: [...input.targets], active: true });
    if (input.correction) Object.assign(metadata[id2], { sourceLabels: ["\u672C\u5730\u66F4\u6B63"], correctionKind: "TEXT", correctionField: input.correction.field, correctionApplicable: input.applicable !== false });
    if (widthCorrection) Object.assign(metadata[id2], { sourceLabels: ["\u672C\u5730\u5BBD\u5EA6\u8C03\u6574"], correctionKind: "WIDTH", correctionWidth: input.correctionWidth, correctionApplicable: true });
  }
  function placement(memberId, parentId, eventId, time) {
    const before = resolved().effective.get(memberId);
    if ((before?.parentId || null) === parentId && (before || parentId === null)) return;
    const action = {
      id: `zhihu:join:${eventId}:${actions.length}`,
      memberId,
      parentId: parentId || "",
      previousId: before?.id || null,
      previousParentId: before?.parentId || null,
      order: actions.length + 1
    };
    actions.push(action);
    actionTimes.set(action.id, time);
    actionSequences.set(action.id, ++displaySequence);
  }
  function checkCycle(changes) {
    const parents = new Map([...navigationParents].map(([member, values]) => [member, new Set(values)]));
    for (const [member, action] of resolved().effective) {
      const values = new Set(navigationParents.get(member));
      if (action.parentId) values.add(action.parentId);
      parents.set(member, values);
    }
    for (const [member, parent] of changes) {
      const values = new Set(navigationParents.get(member));
      if (parent) values.add(parent);
      parents.set(member, values);
    }
    for (const [member] of changes) {
      const active = /* @__PURE__ */ new Set(), finished = /* @__PURE__ */ new Set();
      const visit = (id2) => {
        if (active.has(id2)) fail("\u7EC4\u7EC7\u4E0D\u80FD\u5305\u542B\u81EA\u8EAB\u6216\u5F62\u6210\u5FAA\u73AF\u5D4C\u5957");
        if (finished.has(id2)) return;
        active.add(id2);
        for (const parent of parents.get(id2) || []) visit(parent);
        active.delete(id2);
        finished.add(id2);
      };
      visit(member);
    }
  }
  function ensureAvailable(ids) {
    for (const id2 of ids) if (!available.has(id2) || metadata[id2]?.kind === "membership") fail("\u672C\u5730\u64CD\u4F5C\u5F15\u7528\u4E86\u4E0D\u5B58\u5728\u4E8E\u5F53\u524D\u6587\u6863\u7684\u6D88\u606F");
  }
  function ensureParent(parent) {
    if (parent && (!isOrganization(parent) || inactive().has(parent))) fail("\u6240\u5728\u5206\u7C7B\u4E0D\u662F\u5F53\u524D\u6709\u6548\u7EC4\u7EC7");
  }
  const hasOrganizationMoves = log.operations.some((operation) => operation.mode && ORGANIZATIONS2.has(operation.type));
  for (const relation of [...data.relations]) if (hasOrganizationMoves && !relation.payload?.sourceNavigation && ["question", "type-category", "source-category", "source-folder"].includes(metadata[relation.id]?.kind)) {
    relation.payload = { ...relation.payload, independentMemberships: true };
    const message = byId.get(relation.id);
    message.relationPayload = relation.payload;
    for (const reference of relation.targetRefs) {
      const id2 = reference.messageId || reference.relationId;
      if (id2 && byId.has(id2)) {
        const action = {
          id: `zhihu:join:source:${actions.length}`,
          memberId: id2,
          parentId: relation.id,
          previousId: null,
          previousParentId: null,
          order: actions.length + 1
        };
        actions.push(action);
        actionTimes.set(action.id, "");
        actionSequences.set(action.id, ++displaySequence);
      }
    }
  }
  for (const operation of log.operations) {
    if (!operation.mode) {
      if (operation.type === "AGREE" || operation.type === "DISAGREE") for (const target of operation.targetRelationIds)
        latestStances.set(target, { type: operation.type, messageId: stanceId(operation, target) });
      continue;
    }
    if (operation.overrideRevisionIds !== void 0) fail("\u65B0\u589E\u672C\u5730\u8BB0\u5F55\u4E0D\u80FD\u6539\u5199\u65E7\u7236\u697C\u4FEE\u8BA2");
    const members = operation.memberMessageIds || [], createdIds = operation.createdMessageIds || [], parent = operation.currentClassificationId || null;
    ensureAvailable(operation.sourceMessageIds);
    ensureParent(parent);
    if (operation.mode === "stance") {
      if (!["AGREE", "DISAGREE"].includes(operation.type) || createdIds.length) fail("\u672C\u5730\u8D5E\u540C\u6216\u53CD\u5BF9\u8BB0\u5F55\u683C\u5F0F\u65E0\u6548");
      ensureAvailable(operation.targetRelationIds);
      const nativeReferences = operation.targetReferences !== void 0;
      if (nativeReferences && !equal(members, operation.targetRelationIds)) fail("\u672C\u5730\u8868\u6001\u5730\u5740\u4E0E\u76EE\u6807\u8BB0\u5F55\u4E0D\u4E00\u81F4");
      const targetReferences = operation.targetReferences || operation.targetRelationIds.map((messageId) => ({ messageId }));
      const sourceReferences = operation.sourceReferences || operation.sourceMessageIds.map((messageId) => ({ messageId }));
      for (const reference of [...sourceReferences, ...targetReferences]) checkReference(reference);
      const sourceIds = [...new Set(sourceReferences.map((reference) => reference.messageId))];
      const sourceGroups = sourceIds.length ? sourceIds.map((id2) => sourceReferences.filter((reference) => reference.messageId === id2)) : [[]];
      const records = [];
      const previousParents = new Map([...navigationParents.keys()].map((member) => [member, navigationParent(member)]));
      for (const [member, action] of resolved().effective) previousParents.set(member, action.parentId || null);
      for (const target of targetReferences) {
        if (!nativeReferences && (operation.type !== "DISAGREE" || typeOf(target.messageId) !== "REPLY" && !["local-organization", "local-correction"].includes(metadata[target.messageId]?.kind))) fail("\u65E7\u53CD\u5BF9\u53EA\u80FD\u6307\u5411\u56DE\u590D\u5173\u7CFB\u3001\u672C\u5730\u7EC4\u7EC7\u6216\u66F4\u6B63\uFF0C\u4E0D\u80FD\u9690\u85CF\u539F\u6587");
        const resolvedTarget = resolveStance(target, operation.type === "AGREE" ? "pro" : "con", resolver).target;
        const structure = structuralTarget(resolvedTarget);
        for (const sources of sourceGroups) {
          const id2 = nativeReferences ? stanceId(operation, JSON.stringify([referenceKey(target), sources[0]?.messageId || null])) : stanceId(operation, target.messageId);
          if (structure) latestStances.set(structure, { type: operation.type, messageId: id2 });
          records.push({ id: id2, target, sources });
        }
      }
      let destination = parent;
      const excluded = inactive(), walked = /* @__PURE__ */ new Set();
      while (destination && excluded.has(destination) && !walked.has(destination)) {
        walked.add(destination);
        destination = previousParents.get(destination) || null;
      }
      for (const { id: id2, target, sources } of records) {
        if (!byId.has(target.messageId) || sources.some((reference) => !byId.has(reference.messageId))) continue;
        addRelation({
          id: id2,
          type: operation.type,
          sourceMessageId: sources[0]?.messageId || null,
          targets: [target.messageId],
          createdAt: operation.createdAt,
          ...nativeReferences ? { targetReferences: [target], sourceReferences: sources } : {},
          content: operation.note || void 0,
          kind: "local-operation"
        });
        placement(id2, destination, operation.id, operation.createdAt);
      }
      continue;
    }
    if (operation.mode === "append") {
      const container = operation.sourceMessageIds[0];
      if (!ORGANIZATIONS2.has(operation.type) || operation.sourceMessageIds.length !== 1 || typeOf(container) !== operation.type || !equal(operation.targetRelationIds, [container]) || !members.length || createdIds.length || inactive().has(container)) fail("\u8FFD\u52A0\u8BB0\u5F55\u5FC5\u987B\u6307\u5411\u540C\u7C7B\u578B\u6709\u6548\u7EC4\u7EC7");
      ensureAvailable(members);
      checkCycle(members.map((member) => [member, container]));
      for (const member of members) placement(member, container, operation.id, operation.createdAt);
      continue;
    }
    if (operation.mode !== "create" || !createdIds.length) fail("\u672C\u5730\u521B\u5EFA\u8BB0\u5F55\u7F3A\u5C11\u6D88\u606F");
    const created = createdIds.map((id2) => additions.get(id2) || fail("\u672C\u5730\u64CD\u4F5C\u7F3A\u5C11\u5BF9\u5E94\u6D88\u606F\u5B9A\u4E49"));
    for (const message of created) {
      if (available.has(message.id) || usedMessages.has(message.id) || message.operationId !== operation.id || message.createdAt !== operation.createdAt) fail("\u672C\u5730\u6D88\u606F\u4E0E\u521B\u5EFA\u8BB0\u5F55\u4E0D\u4E00\u81F4");
      usedMessages.add(message.id);
    }
    ensureAvailable(members);
    if (operation.type === "CORRECT") {
      const message = created[0], correction = message?.correction;
      if (created.length !== 1 || operation.sourceMessageIds.length || members.length !== 1 || !equal(operation.targetRelationIds, createdIds) || message.kind !== "relation" || message.relationType !== "CORRECT" || message.sourceMessageId !== null || !equal(message.targetMessageIds, members) || message.title !== void 0 || message.targetLayout !== void 0 || message.authorId !== AUTHOR.id || message.author !== AUTHOR.name) fail("\u672C\u5730\u66F4\u6B63\u5B9A\u4E49\u4E0E\u76EE\u6807\u6216\u4F5C\u8005\u4E0D\u4E00\u81F4");
      if (inactive().has(members[0])) fail("\u4E0D\u80FD\u66F4\u6B63\u5DF2\u5931\u6548\u7684\u7EC4\u7EC7\u6216\u5173\u7CFB");
      if (message.correctionKind === "WIDTH") {
        if (!isCardWidth(message.correctionWidth) || correction || message.content !== "" || !byId.has(members[0])) fail("\u5BBD\u5EA6\u8C03\u6574\u9700\u8981\u4E00\u4E2A\u5F53\u524D\u5B8C\u6574\u6D88\u606F\uFF0C\u4E0D\u80FD\u4FEE\u6539\u6B63\u6587");
        addRelation({
          id: message.id,
          type: "CORRECT",
          sourceMessageId: null,
          targets: members,
          createdAt: message.createdAt,
          kind: "local-correction",
          correctionWidth: message.correctionWidth
        });
        placement(message.id, parent, operation.id, operation.createdAt);
        continue;
      }
      if (!correction || correction.targetMessageId !== members[0] || !message.content.trim()) fail("\u672C\u5730\u66F4\u6B63\u5B9A\u4E49\u4E0E\u76EE\u6807\u6216\u6B63\u6587\u4E0D\u4E00\u81F4");
      const current = correctionBase(data, members[0], correction.field);
      const applicable = current.baseFingerprint === correction.baseFingerprint && current.baseContent === correction.baseContent && current.baseStatus === correction.baseStatus;
      if (!applicable) data.zhihu.warnings.push(`\u66F4\u6B63 ${message.id} \u7684\u539F\u59CB${correction.field === "title" ? "\u6807\u9898" : "\u6B63\u6587"}\u5DF2\u53D8\u5316\uFF1B\u4FDD\u7559\u672C\u5730\u8BB0\u5F55\uFF0C\u672A\u5957\u7528\u5230\u65B0\u7684\u539F\u7AD9\u5185\u5BB9\u3002`);
      addRelation({
        id: message.id,
        type: "CORRECT",
        sourceMessageId: null,
        targets: members,
        content: message.content,
        createdAt: message.createdAt,
        kind: "local-correction",
        correction,
        applicable
      });
      correctionRecords.push({ message, applicable });
      placement(message.id, parent, operation.id, operation.createdAt);
      continue;
    }
    if (operation.type === "REPLY") {
      if (!operation.sourceMessageIds.length || !members.length || created.length !== operation.sourceMessageIds.length || !equal(operation.targetRelationIds, createdIds)) fail("\u65B0\u589E\u56DE\u590D\u7684\u6765\u6E90\u6216\u76EE\u6807\u8BB0\u5F55\u65E0\u6548");
      created.forEach((message, index) => {
        if (message.kind !== "relation" || message.relationType !== "REPLY" || message.sourceMessageId !== operation.sourceMessageIds[index] || !equal(message.targetMessageIds, members) || message.title !== void 0 || message.targetLayout !== void 0) fail("\u65B0\u589E\u56DE\u590D\u5B9A\u4E49\u4E0E\u6765\u6E90\u76EE\u6807\u4E0D\u4E00\u81F4");
        addRelation({
          id: message.id,
          type: "REPLY",
          sourceMessageId: message.sourceMessageId,
          targets: members,
          content: message.content || void 0,
          createdAt: message.createdAt,
          kind: "reply"
        });
        data.zhihu.replyRelations.push({
          id: message.id,
          threadId: metadata[message.sourceMessageId]?.threadId || `local:${data.zhihu.archiveId}`,
          commentId: metadata[message.sourceMessageId]?.sourceId || message.sourceMessageId,
          sourceMessageId: message.sourceMessageId,
          targetMessageIds: [...members],
          source: "manual",
          method: "manual",
          createdAt: message.createdAt,
          authorId: AUTHOR.id,
          author: AUTHOR.name,
          active: true,
          current: true
        });
        placement(message.id, parent, operation.id, operation.createdAt);
      });
      continue;
    }
    if (!ORGANIZATIONS2.has(operation.type) || operation.sourceMessageIds.length) fail("\u672C\u5730\u7EC4\u7EC7\u521B\u5EFA\u8BB0\u5F55\u65E0\u6548");
    const organization = created.at(-1);
    const texts = created.slice(0, -1);
    if (organization.kind !== "relation" || organization.relationType !== operation.type || organization.sourceMessageId !== null || !equal(operation.targetRelationIds, [organization.id]) || texts.length > 1 || texts.some((message) => message.kind !== "text" || message.sourceMessageId !== null || message.targetMessageIds.length)) fail("\u672C\u5730\u7EC4\u7EC7\u6D88\u606F\u4E0E\u521B\u5EFA\u8BB0\u5F55\u4E0D\u4E00\u81F4");
    if (texts.length && !["MERGE", "ARRANGE"].includes(operation.type)) fail("\u5206\u7C7B\u6216\u603B\u7ED3\u4E0D\u80FD\u5939\u5E26\u72EC\u7ACB\u6587\u672C");
    const expectedMembers = [...members, ...operation.type === "ARRANGE" ? texts.map((message) => message.id) : []];
    if (!equal(organization.targetMessageIds, expectedMembers) || operation.type !== "CLASSIFY" && !expectedMembers.length) fail("\u672C\u5730\u7EC4\u7EC7\u6210\u5458\u4E0E\u521B\u5EFA\u8BB0\u5F55\u4E0D\u4E00\u81F4");
    if (["CLASSIFY", "SUMMARY"].includes(operation.type) && !organization.title?.trim()) fail("\u5206\u7C7B\u540D\u79F0\u6216\u603B\u7ED3\u5185\u5BB9\u4E0D\u80FD\u4E3A\u7A7A");
    if (operation.type === "ARRANGE" && !["single-column", "single-row"].includes(organization.targetLayout || "")) fail("\u6392\u5217\u65B9\u5411\u65E0\u6548");
    checkCycle([[organization.id, parent], ...expectedMembers.map((member) => [member, organization.id])]);
    for (const text2 of texts) {
      addText(text2);
      placement(text2.id, parent, operation.id, operation.createdAt);
    }
    addRelation({
      id: organization.id,
      type: operation.type,
      sourceMessageId: null,
      targets: expectedMembers,
      content: organization.content,
      title: organization.title,
      layout: organization.targetLayout,
      createdAt: organization.createdAt,
      kind: "local-organization"
    });
    placement(organization.id, parent, operation.id, operation.createdAt);
    for (const member of expectedMembers) placement(member, organization.id, operation.id, operation.createdAt);
  }
  if (usedMessages.size !== additions.size) fail("\u672C\u5730\u6D88\u606F\u5305\u542B\u65E0\u5BF9\u5E94\u521B\u5EFA\u64CD\u4F5C\u7684\u8BB0\u5F55");
  const hasNativeStances = log.operations.some((operation) => operation.targetReferences !== void 0);
  for (const message of data.messages) if (!hasNativeStances && (message.relationType === "AGREE" || message.relationType === "DISAGREE")) {
    const reference = message.targetRefs?.[0];
    const target = reference?.messageId || reference?.relationId, latestId = target ? latestStances.get(target)?.messageId : void 0;
    if (latestId) {
      message.supersededBy = latestId === message.id ? null : latestId;
      const relation = relationById.get(message.id);
      if (relation) relation.supersededBy = message.supersededBy;
    }
  }
  const rejected = inactive();
  for (const { message, applicable } of correctionRecords) if (!applicable) rejected.add(message.id);
  data.zhihu.inactiveRelationIds = [...rejected].filter((id2) => byId.has(id2));
  for (const reply of data.zhihu.replyRelations) reply.active = !rejected.has(reply.id);
  for (const id2 of Object.keys(metadata)) if (["reply", "local-organization", "local-correction"].includes(metadata[id2].kind)) metadata[id2].active = !rejected.has(id2);
  for (const { message, applicable } of correctionRecords) {
    if (!applicable || rejected.has(message.id)) continue;
    const correction = message.correction, target = byId.get(correction.targetMessageId), info = metadata[target.id];
    (info.localCorrections ||= {})[correction.field] = { id: message.id, content: message.content };
    if (correction.field === "title") {
      target.relationPayload = { ...target.relationPayload, title: message.content };
      const relation = relationById.get(target.id);
      if (relation) relation.payload = target.relationPayload;
    }
  }
  const final = resolved();
  data.zhihu.membershipParents = Object.fromEntries([.../* @__PURE__ */ new Set([...final.trackedMembers, ...navigationParents.keys()])].map((member) => [member, final.effective.has(member) ? final.effective.get(member).parentId || null : navigationParent(member)]));
  for (const action of actions) {
    if (byId.get(action.memberId)?.supersededBy) continue;
    addRelation({
      id: action.id,
      type: "JOIN",
      sourceMessageId: action.parentId || null,
      targets: [action.memberId],
      createdAt: actionTimes.get(action.id) || "",
      kind: "membership",
      membership: action,
      sequence: actionSequences.get(action.id)
    });
  }
  for (const [id2, info] of Object.entries(metadata)) if (info.kind === "local-organization") {
    info.targetMessageIds = [...final.effective].filter(([, action]) => action.parentId === id2).sort((left, right) => left[1].order - right[1].order).map(([member]) => member);
  }
  if (!data.users?.some((user) => user.id === AUTHOR.id) && log.messages.length + log.operations.length > 0)
    (data.users ||= []).push({ id: AUTHOR.id, username: AUTHOR.name, createdAt: "" });
  return data;
}

// frontend/src/utils/zhihuActivities.ts
var object2 = (value) => !!value && typeof value === "object" && !Array.isArray(value);
function invalid(label) {
  throw new Error(`\u77E5\u4E4E\u6765\u6E90\u8BB0\u5F55${label}\u65E0\u6548`);
}
var id = (value, label) => typeof value === "string" && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f]/.test(value) ? value : invalid(`${label}\u7F16\u53F7`);
function optionalText(value, label) {
  if (value != null && typeof value !== "string") invalid(label);
}
function person(value) {
  if (value == null) return;
  if (!object2(value)) invalid("\u884C\u4E3A\u4EBA\u6216\u4F5C\u8005");
  if (value.id != null) id(value.id, "\u884C\u4E3A\u4EBA\u6216\u4F5C\u8005");
  for (const field of ["name", "url", "token"]) optionalText(value[field], "\u884C\u4E3A\u4EBA\u6216\u4F5C\u8005");
}
function validateZhihuActivitySource(value) {
  if (!object2(value) || value.version !== 1 || !["collections", "activities"].includes(value.scope) || !Array.isArray(value.events) || !Array.isArray(value.folders) || !Array.isArray(value.unparsedRecords)) invalid("\u8303\u56F4\u6216\u7248\u672C");
  if (value.events.length + value.folders.length > 1e5) invalid("\u6570\u91CF");
  if (!object2(value.coverage) || typeof value.coverage.scope !== "string" || typeof value.coverage.status !== "string" || typeof value.coverage.pagesComplete !== "boolean" || typeof value.coverage.allHistoryComplete !== "boolean" || typeof value.coverage.reason !== "string") invalid("\u91C7\u96C6\u8303\u56F4");
  for (const field of ["currentEventIds", "currentFolderIds"]) {
    const entries = value.coverage[field];
    if (entries !== void 0 && (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string" || !entry) || new Set(entries).size !== entries.length)) invalid("\u672C\u8F6E\u6765\u6E90\u7F16\u53F7");
  }
  const eventIds = /* @__PURE__ */ new Set(), folderIds = /* @__PURE__ */ new Set();
  for (const entry of value.events) {
    if (!object2(entry)) invalid("\u4E8B\u4EF6");
    const key2 = id(entry.id, "\u4E8B\u4EF6");
    if (eventIds.has(key2)) invalid("\u91CD\u590D\u4E8B\u4EF6");
    eventIds.add(key2);
    if (!["source", "observation"].includes(entry.identity) || !["collection-item", "activity"].includes(entry.kind)) invalid("\u4E8B\u4EF6\u8EAB\u4EFD");
    if (entry.sourceId != null) id(entry.sourceId, "\u539F\u7AD9\u4E8B\u4EF6");
    if (entry.identity === "source" && entry.sourceId == null) invalid("\u539F\u7AD9\u4E8B\u4EF6\u7F16\u53F7");
    if (entry.folderId != null) id(entry.folderId, "\u6536\u85CF\u5939");
    person(entry.actor);
    for (const field of ["verb", "actionText", "type", "createdAt", "createdAtText"]) optionalText(entry[field], field);
    if (typeof entry.sourceUrl !== "string" || typeof entry.capturedAt !== "string") invalid("\u4E8B\u4EF6\u6765\u6E90");
    if (!object2(entry.target)) invalid("\u4E8B\u4EF6\u76EE\u6807");
    if (entry.target.id != null) id(entry.target.id, "\u76EE\u6807");
    for (const field of ["type", "url"]) optionalText(entry.target[field], "\u76EE\u6807");
    person(entry.target.author);
    if (entry.versions !== void 0 && !Array.isArray(entry.versions)) invalid("\u4E8B\u4EF6\u89C2\u5BDF\u5386\u53F2");
  }
  for (const entry of value.folders) {
    if (!object2(entry)) invalid("\u6536\u85CF\u5939");
    const key2 = id(entry.id, "\u6536\u85CF\u5939");
    if (folderIds.has(key2)) invalid("\u91CD\u590D\u6536\u85CF\u5939");
    folderIds.add(key2);
    for (const field of ["title", "description", "createdAt", "updatedAt"]) optionalText(entry[field], "\u6536\u85CF\u5939");
    person(entry.creator);
    if (entry.isPublic != null && typeof entry.isPublic !== "boolean") invalid("\u6536\u85CF\u5939\u516C\u5F00\u72B6\u6001");
    if (entry.itemCount != null && (!Number.isSafeInteger(entry.itemCount) || entry.itemCount < 0)) invalid("\u6536\u85CF\u5939\u6570\u91CF");
    if (typeof entry.url !== "string" || typeof entry.sourceUrl !== "string" || typeof entry.capturedAt !== "string") invalid("\u6536\u85CF\u5939\u6765\u6E90");
    if (entry.versions !== void 0 && !Array.isArray(entry.versions)) invalid("\u6536\u85CF\u5939\u89C2\u5BDF\u5386\u53F2");
  }
}
function activityEvidenceText(event, target, returned = null) {
  const targetStatus = object2(target?.completeness) ? target.completeness.body : "unknown";
  const missing = !["answer", "article", "pin"].includes(event.target.type || "") ? "\u76EE\u6807\u7C7B\u578B\u672A\u9002\u914D\uFF0C\u672A\u8865\u5199\u6B63\u6587\u3002" : !target ? "\u76EE\u6807\u6B63\u6587\u672A\u53D6\u5F97\u3002" : targetStatus === "complete" ? null : targetStatus === "partial" ? "\u76EE\u6807\u6B63\u6587\u4EC5\u53D6\u5F97\u90E8\u5206\u3002" : "\u76EE\u6807\u6B63\u6587\u5B8C\u6574\u6027\u672A\u786E\u8BA4\u3002";
  const lines = [
    event.kind === "collection-item" ? "\u77E5\u4E4E\u6536\u85CF\u6765\u6E90\u8BB0\u5F55\uFF08\u975E\u516C\u8BBA\u8868\u6001\uFF09" : "\u77E5\u4E4E\u52A8\u6001\u6765\u6E90\u8BB0\u5F55\uFF08\u975E\u516C\u8BBA\u8868\u6001\uFF09",
    `\u6765\u6E90\u72B6\u6001\uFF1A${returned === null ? "\u672C\u8F6E\u662F\u5426\u8FD4\u56DE\u672A\u8BB0\u5F55" : returned ? "\u672C\u8F6E\u8FD4\u56DE" : "\u5386\u53F2\u4FDD\u7559\uFF08\u672C\u8F6E\u672A\u8FD4\u56DE\uFF0C\u4E0D\u4EE3\u8868\u53D6\u6D88\uFF09"}`,
    `\u884C\u4E3A\u4EBA\uFF1A${event.actor?.name || "\u672A\u53D6\u5F97"}`,
    `\u539F\u7AD9\u884C\u4E3A\u6587\u5B57\uFF1A${event.actionText || "\u672A\u63D0\u4F9B"}`,
    `\u539F\u59CB\u884C\u4E3A\u6807\u8BC6\uFF1A${event.verb || "\u672A\u63D0\u4F9B"}`,
    `\u884C\u4E3A\u65F6\u95F4\uFF1A${event.createdAtText || event.createdAt || "\u672A\u53D6\u5F97\uFF08\u4E0D\u4EE5\u4F5C\u54C1\u53D1\u5E03\u65F6\u95F4\u4EE3\u66FF\uFF09"}`,
    `\u76EE\u6807\u7C7B\u578B\uFF1A${event.target.type || "\u672A\u63D0\u4F9B"}`,
    `\u76EE\u6807\u7F16\u53F7\uFF1A${event.target.id || "\u672A\u53D6\u5F97"}`,
    `\u76EE\u6807\u539F\u4F5C\u8005\uFF1A${target?.author?.name || event.target.author?.name || "\u672A\u53D6\u5F97"}`,
    ...target?.title ? [`\u76EE\u6807\u6807\u9898\uFF1A${target.title}`] : [],
    ...event.folderId ? [`\u6536\u85CF\u5939\u7F16\u53F7\uFF1A${event.folderId}`] : [],
    ...event.target.url ? [`\u76EE\u6807\u539F\u7AD9\u94FE\u63A5\uFF1A${event.target.url}`] : [],
    `\u91C7\u96C6\u6765\u6E90\uFF1A${event.sourceUrl}`,
    ...missing ? [missing] : [],
    ...target ? ["\u76EE\u6807\u539F\u6587\u5DF2\u4FDD\u5B58\u5728\u672C\u5730\uFF0C\u53EF\u6CBF\u5F15\u7528\u9605\u8BFB\uFF1B\u76EE\u6807\u4F5C\u8005\u4E0E\u884C\u4E3A\u4EBA\u5206\u522B\u8BB0\u5F55\u3002"] : []
  ];
  return { content: lines.join("\n"), missing };
}

// frontend/src/utils/zhihuRelations.mjs
var FORMAT = "gonglun-zhihu-overrides";
var keyOf = (threadId, commentId2) => JSON.stringify([threadId, commentId2]);
var identifier = (value, label) => {
  if (typeof value !== "string" || !value) throw new TypeError(`${label}\u5FC5\u987B\u662F\u975E\u7A7A\u5B57\u7B26\u4E32`);
  return value;
};
function createOverrides() {
  return { format: FORMAT, version: 2, revisions: [] };
}
function parentIds(value) {
  let ids;
  if (Object.hasOwn(value, "parentCommentIds")) {
    if (!Array.isArray(value.parentCommentIds)) throw new TypeError("\u56DE\u590D\u76EE\u6807\u5FC5\u987B\u662F\u7F16\u53F7\u6570\u7EC4");
    ids = [...new Set(value.parentCommentIds.map((entry) => identifier(entry, "\u7236\u8BC4\u8BBA\u7F16\u53F7")))];
    const scalar = ids.length === 1 ? ids[0] : null;
    if (Object.hasOwn(value, "parentCommentId") && value.parentCommentId !== scalar) throw new TypeError("\u5355\u4E2A\u56DE\u590D\u76EE\u6807\u4E0E\u56DE\u590D\u76EE\u6807\u6570\u7EC4\u4E0D\u4E00\u81F4");
  } else {
    ids = value.parentCommentId === null ? [] : [identifier(value.parentCommentId, "\u7236\u8BC4\u8BBA\u7F16\u53F7")];
  }
  return ids;
}
function methodOf(revision) {
  return revision.action === "set" ? revision.method || "manual" : null;
}
function validateOverrides(value) {
  if (value?.format !== FORMAT || ![1, 2].includes(value.version) || !Array.isArray(value.revisions)) throw new TypeError("\u4E0D\u652F\u6301\u7684\u5173\u7CFB\u8C03\u6574\u6587\u4EF6");
  const ids = /* @__PURE__ */ new Set();
  for (const revision of value.revisions) {
    identifier(revision?.id, "\u4FEE\u8BA2\u7F16\u53F7");
    if (ids.has(revision.id)) throw new TypeError("\u5173\u7CFB\u8C03\u6574\u6587\u4EF6\u5305\u542B\u91CD\u590D\u4FEE\u8BA2\u7F16\u53F7");
    ids.add(revision.id);
    identifier(revision.threadId, "\u8BA8\u8BBA\u7F16\u53F7");
    identifier(revision.commentId, "\u8BC4\u8BBA\u7F16\u53F7");
    if (!["set", "reset"].includes(revision.action)) throw new TypeError("\u5173\u7CFB\u8C03\u6574\u52A8\u4F5C\u65E0\u6548");
    if (revision.action === "set") parentIds(revision);
    if (revision.method !== void 0 && revision.method !== null && !["sequence", "manual"].includes(revision.method)) throw new TypeError("\u5173\u7CFB\u6574\u7406\u65B9\u6CD5\u65E0\u6548");
    if (revision.batchId !== void 0) identifier(revision.batchId, "\u6279\u6B21\u7F16\u53F7");
    if (revision.undoOfBatchId !== void 0) identifier(revision.undoOfBatchId, "\u88AB\u64A4\u9500\u6279\u6B21\u7F16\u53F7");
    if (revision.note !== void 0 && typeof revision.note !== "string") throw new TypeError("\u8C03\u6574\u8BF4\u660E\u5FC5\u987B\u662F\u6587\u5B57");
    if (typeof revision.createdAt !== "string") throw new TypeError("\u5173\u7CFB\u8C03\u6574\u65F6\u95F4\u65E0\u6548");
    at(revision.createdAt);
  }
  return value;
}
function upgradeOverrides(value) {
  validateOverrides(value);
  return { format: FORMAT, version: 2, revisions: value.revisions.map((revision) => {
    const next = { ...structuredClone(revision), method: methodOf(revision) };
    if (revision.action === "set") {
      next.parentCommentIds = parentIds(revision);
      next.parentCommentId = next.parentCommentIds.length === 1 ? next.parentCommentIds[0] : null;
    }
    return next;
  }) };
}
function commentIndex(archive) {
  if (!archive || !Array.isArray(archive.comments)) throw new TypeError("\u5F52\u6863\u7F3A\u5C11\u8BC4\u8BBA\u5217\u8868");
  const records = /* @__PURE__ */ new Map();
  const aliases = /* @__PURE__ */ new Map();
  for (const comment of archive.comments) {
    const threadId = identifier(comment.threadId, "\u8BA8\u8BBA\u7F16\u53F7");
    const commentId2 = identifier(comment.sourceId || comment.id, "\u8BC4\u8BBA\u7F16\u53F7");
    const key2 = keyOf(threadId, commentId2);
    if (records.has(key2)) throw new TypeError("\u540C\u4E00\u8BA8\u8BBA\u5305\u542B\u91CD\u590D\u8BC4\u8BBA\u7F16\u53F7\uFF0C\u65E0\u6CD5\u53EF\u9760\u8C03\u6574\u5173\u7CFB");
    records.set(key2, { key: key2, threadId, commentId: commentId2, comment });
    for (const alias of new Set([commentId2, comment.id].filter(Boolean))) {
      identifier(alias, "\u8BC4\u8BBA\u7F16\u53F7");
      const aliasKey = keyOf(threadId, alias);
      if (aliases.has(aliasKey) && aliases.get(aliasKey) !== key2) throw new TypeError("\u8BC4\u8BBA\u7F16\u53F7\u522B\u540D\u6709\u51B2\u7A81\uFF0C\u65E0\u6CD5\u53EF\u9760\u8C03\u6574\u5173\u7CFB");
      aliases.set(aliasKey, key2);
    }
  }
  const resolve = (threadId, commentId2) => commentId2 === null || commentId2 === void 0 ? null : records.get(aliases.get(keyOf(threadId, commentId2))) || null;
  return { records, resolve };
}
function relationIssue(comment) {
  return (comment.issues || []).some((value) => {
    const code = typeof value === "string" ? value : value?.code || "";
    return /parent|root|reply|relation|context|父评论|根评论|回复对象|关系/.test(code);
  });
}
function build(archive, overrides) {
  validateOverrides(overrides);
  const index = commentIndex(archive);
  const latest = /* @__PURE__ */ new Map();
  for (const revision of overrides.revisions) {
    const record2 = index.resolve(revision.threadId, revision.commentId);
    if (record2) latest.set(record2.key, revision);
  }
  const rows = /* @__PURE__ */ new Map();
  for (const record2 of index.records.values()) {
    const { comment, threadId, commentId: commentId2, key: key2 } = record2;
    const originalParentCommentId = comment.parentCommentId ?? null;
    if (originalParentCommentId !== null) identifier(originalParentCommentId, "\u539F\u59CB\u7236\u8BC4\u8BBA\u7F16\u53F7");
    const originalParent = index.resolve(threadId, originalParentCommentId);
    const root = index.resolve(threadId, comment.rootCommentId);
    const originalRoot = !originalParentCommentId && root?.key === key2 && !comment.replyToAuthor && !relationIssue(comment);
    const revision = latest.get(key2);
    const manual = revision?.action === "set";
    const selectedParentIds = manual ? parentIds(revision) : originalParentCommentId ? [originalParentCommentId] : [];
    const parents = selectedParentIds.map((parentId) => index.resolve(threadId, parentId));
    const effectiveParentCommentIds = [...new Set(selectedParentIds.map((parentId, position) => parents[position]?.commentId || parentId))];
    const source = manual ? "manual" : originalParentCommentId || originalRoot ? "original" : "unknown";
    const row = {
      threadId,
      commentId: commentId2,
      originalParentCommentId,
      effectiveParentCommentIds,
      effectiveParentCommentId: effectiveParentCommentIds.length === 1 ? effectiveParentCommentIds[0] : null,
      source,
      ...revision ? { revisionId: revision.id } : {},
      method: manual ? methodOf(revision) : null,
      ...revision?.batchId ? { batchId: revision.batchId } : {},
      needsReview: source === "unknown" || parents.some((parent) => !parent)
    };
    const rootEvidence = !manual && root && root.key !== key2 ? root.key : null;
    rows.set(key2, { row, parentKeys: parents.flatMap((parent) => parent ? [parent.key] : []), rootEvidence, record: record2 });
  }
  return { ...index, rows, latest };
}
function ancestorKeys(entry) {
  return [...new Set([...entry?.parentKeys || [], entry?.rootEvidence].filter(Boolean))];
}
function cycleReachability(rows) {
  const colors = /* @__PURE__ */ new Map();
  const positions = /* @__PURE__ */ new Map();
  const cycles = /* @__PURE__ */ new Set();
  const reverse = /* @__PURE__ */ new Map();
  for (const [key2, entry] of rows) {
    for (const target of ancestorKeys(entry)) {
      if (!reverse.has(target)) reverse.set(target, []);
      reverse.get(target).push(key2);
    }
  }
  for (const start of rows.keys()) {
    if (colors.has(start)) continue;
    const stack = [];
    const push = (key2) => {
      positions.set(key2, stack.length);
      colors.set(key2, 1);
      stack.push({ key: key2, targets: ancestorKeys(rows.get(key2)).filter((target) => rows.has(target)), index: 0 });
    };
    push(start);
    while (stack.length) {
      const current = stack.at(-1);
      if (current.index >= current.targets.length) {
        colors.set(current.key, 2);
        positions.delete(current.key);
        stack.pop();
        continue;
      }
      const target = current.targets[current.index++];
      if (!colors.has(target)) push(target);
      else if (colors.get(target) === 1) {
        for (let index = positions.get(target); index < stack.length; index++) cycles.add(stack[index].key);
      }
    }
  }
  const affected = new Set(cycles);
  const pending = [...cycles];
  for (let index = 0; index < pending.length; index++) {
    for (const dependent of reverse.get(pending[index]) || []) {
      if (affected.has(dependent)) continue;
      affected.add(dependent);
      pending.push(dependent);
    }
  }
  return affected;
}
function getRelations(archive, overrides = createOverrides()) {
  const view = build(archive, overrides);
  const cycles = cycleReachability(view.rows);
  return [...view.rows.entries()].map(([key2, { row }]) => ({ ...row, needsReview: row.needsReview || cycles.has(key2) }));
}
function at(value) {
  const current = typeof value === "function" ? value() : value;
  if (typeof current === "string" && !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(current)) throw new TypeError("\u5173\u7CFB\u8C03\u6574\u65F6\u95F4\u65E0\u6548");
  const date = new Date(current ?? Date.now());
  if (!Number.isFinite(date.getTime())) throw new TypeError("\u5173\u7CFB\u8C03\u6574\u65F6\u95F4\u65E0\u6548");
  return date.toISOString();
}
function materializeRelations(archive, overrides = createOverrides()) {
  return {
    format: "gonglun-zhihu-reviewed",
    version: 2,
    archive: structuredClone(archive),
    relations: getRelations(archive, overrides),
    overrides: upgradeOverrides(overrides)
  };
}

// frontend/src/utils/zhihuArchive.ts
function createEmptyZhihuLocalOperations() {
  return { format: "gonglun-zhihu-local-operations", version: 3, operations: [], replyDefinitions: [], messages: [] };
}
var object3 = (value) => !!value && typeof value === "object" && !Array.isArray(value);
function fail2(message) {
  throw new Error(message);
}
var key = (threadId, commentId2) => JSON.stringify([threadId, commentId2]);
var identifier2 = (value, label) => typeof value === "string" && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f]/.test(value) ? value : fail2(`${label}\u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u7F16\u53F7`);
var optionalString = (value, label) => value == null || typeof value === "string" ? void 0 : fail2(`${label}\u5FC5\u987B\u662F\u6587\u5B57`);
var itemId = (item) => `zhihu:item:${encodeURIComponent(item.type)}:${encodeURIComponent(item.id)}`;
var commentId = (threadId, id2) => `zhihu:comment:${encodeURIComponent(threadId)}:${encodeURIComponent(id2)}`;
var canonicalThread = (item) => `${item.type}:${item.id}`;
var questionMessageId = (id2) => `zhihu:question:${encodeURIComponent(id2)}`;
var TYPE_CATEGORIES = [{ type: "answer", title: "\u56DE\u7B54" }, { type: "article", title: "\u6587\u7AE0" }, { type: "pin", title: "\u60F3\u6CD5" }];
var CATEGORY_AUTHOR = { id: "zhihu:viewer-category", name: "\u9605\u89C8\u5206\u7C7B" };
var LOCAL_AUTHOR = { id: "zhihu:local-editor", name: "\u672C\u5730\u6574\u7406\u8005" };
function shortHash(value) {
  let hash2 = 14695981039346656037n;
  for (const character of value) hash2 = BigInt.asUintN(64, (hash2 ^ BigInt(character.codePointAt(0))) * 1099511628211n);
  return hash2.toString(16).padStart(16, "0");
}
function isZhihuInput(value) {
  return object3(value) && (value.format === "gonglun-zhihu-archive" || value.format === "gonglun-zhihu-reviewed");
}
function isZhihuViewingData(value) {
  return object3(value) && value.format === "gonglun-view-3" && object3(value.zhihu) && isZhihuInput(value.zhihu.archive);
}
function cloneInput(value) {
  let nodes = 0, characters = 0;
  const seen = /* @__PURE__ */ new Set();
  function copy(entry, depth) {
    if (++nodes > 8e6) return fail2("\u77E5\u4E4E\u6587\u4EF6\u8FC7\u5927\uFF1A\u539F\u59CB\u8D44\u6599\u4E0E\u6574\u7406\u65E5\u5FD7\u8D85\u8FC7 8000000 \u4E2A\u6570\u636E\u8282\u70B9");
    if (depth > 50) return fail2("\u77E5\u4E4E\u6587\u4EF6\u5D4C\u5957\u8FC7\u6DF1\uFF1A\u6700\u591A 50 \u5C42");
    if (entry === null || typeof entry === "boolean") return entry;
    if (typeof entry === "number") return Number.isFinite(entry) ? entry : fail2("\u6587\u4EF6\u5305\u542B\u65E0\u6548\u6570\u5B57");
    if (typeof entry === "string") {
      characters += entry.length;
      if (characters > 1e8) return fail2("\u77E5\u4E4E\u6587\u4EF6\u6587\u5B57\u91CF\u8FC7\u5927");
      return entry;
    }
    if (!object3(entry) && !Array.isArray(entry)) return fail2("\u77E5\u4E4E\u6587\u4EF6\u5FC5\u987B\u662F\u666E\u901A JSON \u6570\u636E");
    if (seen.has(entry)) return fail2("\u77E5\u4E4E\u6587\u4EF6\u5305\u542B\u5FAA\u73AF\u5F15\u7528");
    seen.add(entry);
    let result;
    if (Array.isArray(entry)) result = entry.map((child) => copy(child, depth + 1));
    else {
      const fields = {};
      for (const [name, child] of Object.entries(entry)) {
        if (["__proto__", "prototype", "constructor"].includes(name)) return fail2("\u77E5\u4E4E\u6587\u4EF6\u5305\u542B\u4E0D\u5B89\u5168\u5B57\u6BB5");
        if (child !== void 0) fields[name] = copy(child, depth + 1);
      }
      result = fields;
    }
    seen.delete(entry);
    return result;
  }
  return copy(value, 0);
}
function cloneViewingSource(value) {
  const archive = isZhihuViewingData(value) ? value.zhihu.archive : object3(value) && value.format === "gonglun-zhihu-reviewed" ? value.archive : value;
  if (object3(archive)) {
    if (Array.isArray(archive.items) && Array.isArray(archive.comments) && archive.items.length + archive.comments.length > 1e5) fail2("\u5355\u4EFD\u77E5\u4E4E\u5F52\u6863\u8BB0\u5F55\u8FC7\u591A");
    const activity = archive.activitySource;
    if (object3(activity) && Array.isArray(activity.events) && Array.isArray(activity.folders) && activity.events.length + activity.folders.length > 1e5) fail2("\u77E5\u4E4E\u6765\u6E90\u8BB0\u5F55\u6570\u91CF\u65E0\u6548");
  }
  if (isZhihuViewingData(value)) return cloneInput({
    format: value.format,
    zhihu: { archive: value.zhihu.archive, overrides: value.zhihu.overrides, localOperations: value.zhihu.localOperations },
    ...value.view !== void 0 ? { view: value.view } : {}
  });
  if (object3(value) && value.format === "gonglun-zhihu-reviewed") return cloneInput({
    format: value.format,
    version: value.version,
    archive: value.archive,
    overrides: value.overrides,
    localOperations: value.localOperations,
    ...value.view !== void 0 ? { view: value.view } : {}
  });
  return cloneInput(value);
}
function validatePerson(value) {
  if (value == null) return;
  if (!object3(value)) fail2("\u539F\u7AD9\u4F5C\u8005\u8D44\u6599\u65E0\u6548");
  const person2 = value;
  if (person2.id != null) identifier2(person2.id, "\u4F5C\u8005");
  optionalString(person2.name, "\u4F5C\u8005\u540D\u79F0");
  optionalString(person2.url, "\u4F5C\u8005\u94FE\u63A5");
}
function validateFields(value) {
  if (!object3(value)) fail2("\u539F\u7AD9\u8BB0\u5F55\u65E0\u6548");
  const record2 = value;
  identifier2(record2.id, "\u539F\u7AD9\u8BB0\u5F55");
  if (typeof record2.text !== "string") fail2("\u539F\u7AD9\u6B63\u6587\u5FC5\u987B\u662F\u7EAF\u6587\u5B57");
  validatePerson(record2.author);
  optionalString(record2.createdAt, "\u539F\u7AD9\u65F6\u95F4");
  optionalString(record2.createdAtText, "\u539F\u7AD9\u65F6\u95F4\u6587\u5B57");
  if (record2.sourceLabels !== void 0 && (!Array.isArray(record2.sourceLabels) || record2.sourceLabels.some((label) => typeof label !== "string"))) fail2("\u539F\u7AD9\u5185\u5BB9\u6807\u8BC6\u65E0\u6548");
}
function validateQuestion(value, requireId = true) {
  if (!object3(value)) fail2("\u539F\u7AD9\u95EE\u9898\u8D44\u6599\u65E0\u6548");
  const question = value;
  if (requireId || question.id != null) identifier2(question.id, "\u95EE\u9898");
  for (const name of ["title", "text", "url", "createdAt", "createdAtText"]) optionalString(question[name], `\u95EE\u9898${name}`);
  validatePerson(question.author);
  if (question.sourceLabels !== void 0 && (!Array.isArray(question.sourceLabels) || question.sourceLabels.some((label) => typeof label !== "string"))) fail2("\u95EE\u9898\u5185\u5BB9\u6807\u8BC6\u65E0\u6548");
}
function validateArchive(value) {
  if (!object3(value) || value.format !== "gonglun-zhihu-archive" || value.version !== 1) return fail2("\u4E0D\u652F\u6301\u7684\u77E5\u4E4E\u5F52\u6863\u7248\u672C");
  if (value.platform !== void 0 && value.platform !== "zhihu") fail2("\u5F52\u6863\u6765\u6E90\u5E73\u53F0\u4E0D\u662F\u77E5\u4E4E");
  if (!Array.isArray(value.items) || !Array.isArray(value.comments)) return fail2("\u77E5\u4E4E\u5F52\u6863\u7F3A\u5C11\u4F5C\u54C1\u6216\u8BC4\u8BBA\u5217\u8868");
  if (value.items.length + value.comments.length > 1e5) fail2("\u5355\u4EFD\u77E5\u4E4E\u5F52\u6863\u8BB0\u5F55\u8FC7\u591A");
  validatePerson(value.owner);
  const ids = /* @__PURE__ */ new Set();
  for (const item of value.items) {
    validateFields(item);
    if (!["answer", "article", "pin"].includes(item.type)) fail2("\u77E5\u4E4E\u4F5C\u54C1\u7C7B\u578B\u65E0\u6548");
    optionalString(item.title, "\u4F5C\u54C1\u6807\u9898");
    optionalString(item.url, "\u4F5C\u54C1\u94FE\u63A5");
    if (item.question != null) validateQuestion(item.question, false);
    const id2 = canonicalThread(item);
    if (ids.has(id2)) fail2("\u77E5\u4E4E\u5F52\u6863\u5305\u542B\u91CD\u590D\u4F5C\u54C1\u7F16\u53F7");
    ids.add(id2);
  }
  for (const comment of value.comments) {
    validateFields(comment);
    identifier2(comment.threadId, "\u8BA8\u8BBA");
    for (const name of ["sourceId", "parentCommentId", "rootCommentId"]) if (comment[name] != null) identifier2(comment[name], name);
    validatePerson(comment.replyToAuthor);
    if (comment.issues !== void 0 && !Array.isArray(comment.issues)) fail2("\u8BC4\u8BBA\u5B8C\u6574\u6027\u8BF4\u660E\u65E0\u6548");
  }
  if (value.questions !== void 0) {
    if (!Array.isArray(value.questions)) fail2("\u95EE\u9898\u5217\u8868\u65E0\u6548");
    const seen = /* @__PURE__ */ new Set();
    for (const question of value.questions) {
      validateQuestion(question);
      if (seen.has(question.id)) fail2("\u77E5\u4E4E\u5F52\u6863\u5305\u542B\u91CD\u590D\u95EE\u9898\u7F16\u53F7");
      seen.add(question.id);
    }
  }
  if (value.activitySource !== void 0) validateZhihuActivitySource(value.activitySource);
  return value;
}
function safeUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}
function exactTime(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? value : "";
}
function validateLocalOperations(value) {
  if (value === void 0) return createEmptyZhihuLocalOperations();
  if (!object3(value) || value.format !== "gonglun-zhihu-local-operations" || ![1, 2, 3].includes(value.version) || !Array.isArray(value.operations) || value.replyDefinitions !== void 0 && !Array.isArray(value.replyDefinitions) || value.messages !== void 0 && !Array.isArray(value.messages)) return fail2("\u672C\u5730\u5173\u7CFB\u64CD\u4F5C\u8BB0\u5F55\u683C\u5F0F\u65E0\u6548");
  const ids = /* @__PURE__ */ new Set();
  const list = (entry, label, allowRepeatedIds = false) => {
    if (!Array.isArray(entry)) return fail2(`${label}\u5FC5\u987B\u662F\u7F16\u53F7\u6570\u7EC4`);
    const result = entry.map((id2) => identifier2(id2, label));
    if (!allowRepeatedIds && new Set(result).size !== result.length) fail2(`${label}\u5305\u542B\u91CD\u590D\u7F16\u53F7`);
    return result;
  };
  const operations = value.operations.map((entry) => {
    if (!object3(entry) || !["REPLY", "AGREE", "DISAGREE", "CLASSIFY", "SUMMARY", "MERGE", "ARRANGE", "CORRECT"].includes(entry.type) || entry.type === "CORRECT" && value.version !== 3) return fail2("\u672C\u5730\u5173\u7CFB\u64CD\u4F5C\u7C7B\u578B\u6216\u7248\u672C\u65E0\u6548");
    const id2 = identifier2(entry.id, "\u672C\u5730\u64CD\u4F5C");
    if (ids.has(id2)) fail2("\u672C\u5730\u64CD\u4F5C\u7F16\u53F7\u91CD\u590D");
    ids.add(id2);
    if (!exactTime(entry.createdAt) || typeof entry.note !== "string" || entry.note.length > 1e4) fail2("\u672C\u5730\u64CD\u4F5C\u65F6\u95F4\u6216\u8BF4\u660E\u65E0\u6548");
    const hasReferences = entry.targetReferences !== void 0 || entry.sourceReferences !== void 0;
    if (hasReferences && (entry.mode !== "stance" || !["AGREE", "DISAGREE"].includes(entry.type) || value.version !== 3)) fail2("\u53EA\u6709\u65B0\u7248\u8D5E\u540C\u6216\u53CD\u5BF9\u53EF\u4EE5\u643A\u5E26\u6D88\u606F\u90E8\u4EF6\u5730\u5740");
    const targetRelationIds = list(entry.targetRelationIds, "\u672C\u5730\u64CD\u4F5C\u76EE\u6807", hasReferences);
    const sourceMessageIds = list(entry.sourceMessageIds ?? [], "\u672C\u5730\u64CD\u4F5C\u6765\u6E90", hasReferences);
    const references = hasReferences ? {
      targetReferences: validateZhihuLocalReferences(entry.targetReferences, targetRelationIds, "\u8868\u6001\u76EE\u6807"),
      sourceReferences: validateZhihuLocalReferences(entry.sourceReferences, sourceMessageIds, "\u8868\u6001\u6765\u6E90")
    } : {};
    if (!targetRelationIds.length) fail2("\u672C\u5730\u64CD\u4F5C\u7F3A\u5C11\u56DE\u590D\u5173\u7CFB\u76EE\u6807");
    if (entry.mode !== void 0 && (!["create", "append", "stance"].includes(entry.mode) || value.version === 1)) fail2("\u672C\u5730\u64CD\u4F5C\u6A21\u5F0F\u6216\u7248\u672C\u65E0\u6548");
    if (entry.type === "CORRECT" && entry.mode !== "create") fail2("\u672C\u5730\u66F4\u6B63\u5FC5\u987B\u662F\u72EC\u7ACB\u521B\u5EFA\u8BB0\u5F55");
    if (entry.currentClassificationId != null) identifier2(entry.currentClassificationId, "\u6240\u5728\u5206\u7C7B");
    return {
      id: id2,
      type: entry.type,
      createdAt: entry.createdAt,
      targetRelationIds,
      sourceMessageIds,
      note: entry.note,
      ...references,
      ...entry.overrideRevisionIds !== void 0 ? { overrideRevisionIds: list(entry.overrideRevisionIds, "\u5BF9\u5E94\u5173\u7CFB\u4FEE\u8BA2") } : {},
      ...entry.mode !== void 0 ? { mode: entry.mode } : {},
      ...entry.createdMessageIds !== void 0 ? { createdMessageIds: list(entry.createdMessageIds, "\u672C\u5730\u65B0\u589E\u6D88\u606F") } : {},
      ...entry.memberMessageIds !== void 0 ? { memberMessageIds: list(entry.memberMessageIds, "\u672C\u5730\u7EC4\u7EC7\u6210\u5458", hasReferences) } : {},
      ...entry.currentClassificationId !== void 0 ? { currentClassificationId: entry.currentClassificationId } : {}
    };
  });
  ids.clear();
  const replyDefinitions = (value.replyDefinitions || []).map((entry) => {
    if (!object3(entry) || !["original", "manual"].includes(entry.source) || ![null, "sequence", "manual"].includes(entry.method)) return fail2("\u56DE\u590D\u5173\u7CFB\u7248\u672C\u8D44\u6599\u65E0\u6548");
    const id2 = identifier2(entry.id, "\u56DE\u590D\u7248\u672C");
    if (ids.has(id2)) fail2("\u56DE\u590D\u5173\u7CFB\u7248\u672C\u7F16\u53F7\u91CD\u590D");
    ids.add(id2);
    if (typeof entry.createdAt !== "string" || entry.createdAt !== "" && !exactTime(entry.createdAt) || typeof entry.author !== "string") fail2("\u56DE\u590D\u7248\u672C\u65F6\u95F4\u6216\u4F5C\u8005\u65E0\u6548");
    const targetMessageIds = list(entry.targetMessageIds, "\u56DE\u590D\u7248\u672C\u76EE\u6807");
    if (!targetMessageIds.length) fail2("\u56DE\u590D\u7248\u672C\u7F3A\u5C11\u76EE\u6807");
    return {
      id: id2,
      threadId: identifier2(entry.threadId, "\u56DE\u590D\u8BA8\u8BBA"),
      commentId: identifier2(entry.commentId, "\u56DE\u590D\u8BC4\u8BBA"),
      sourceMessageId: identifier2(entry.sourceMessageId, "\u56DE\u590D\u6765\u6E90"),
      targetMessageIds,
      source: entry.source,
      method: entry.method,
      ...entry.revisionId !== void 0 ? { revisionId: identifier2(entry.revisionId, "\u56DE\u590D\u4FEE\u8BA2") } : {},
      createdAt: entry.createdAt,
      authorId: identifier2(entry.authorId, "\u56DE\u590D\u4F5C\u8005"),
      author: entry.author
    };
  });
  ids.clear();
  const messages = (value.messages || []).map((entry) => {
    if (value.version === 1 || !object3(entry) || !["text", "relation"].includes(entry.kind)) return fail2("\u672C\u5730\u65B0\u589E\u6D88\u606F\u683C\u5F0F\u65E0\u6548");
    const id2 = identifier2(entry.id, "\u672C\u5730\u6D88\u606F");
    if (ids.has(id2)) fail2("\u672C\u5730\u65B0\u589E\u6D88\u606F\u7F16\u53F7\u91CD\u590D");
    ids.add(id2);
    if (!id2.startsWith("zhihu:added:") || !exactTime(entry.createdAt) || typeof entry.content !== "string") fail2("\u672C\u5730\u6D88\u606F\u7F16\u53F7\u3001\u65F6\u95F4\u6216\u6B63\u6587\u65E0\u6548");
    if (entry.sourceMessageId !== null) identifier2(entry.sourceMessageId, "\u672C\u5730\u6D88\u606F\u6765\u6E90");
    if (entry.kind === "relation" && !["REPLY", "CLASSIFY", "SUMMARY", "MERGE", "ARRANGE", "CORRECT"].includes(entry.relationType)) fail2("\u672C\u5730\u65B0\u589E\u5173\u7CFB\u7C7B\u578B\u65E0\u6548");
    if (entry.kind === "text" && entry.relationType !== void 0) fail2("\u672C\u5730\u6587\u672C\u4E0D\u80FD\u4F2A\u88C5\u5173\u7CFB");
    optionalString(entry.title, "\u672C\u5730\u7EC4\u7EC7\u6807\u9898");
    if (entry.targetLayout !== void 0 && !["single-column", "multi-column", "single-row"].includes(entry.targetLayout)) fail2("\u672C\u5730\u7EC4\u7EC7\u6392\u5217\u65B9\u5F0F\u65E0\u6548");
    let correction, correctionWidth;
    if (entry.relationType === "CORRECT") {
      if (value.version !== 3 || entry.authorId !== LOCAL_AUTHOR.id || entry.author !== LOCAL_AUTHOR.name) fail2("\u672C\u5730\u66F4\u6B63\u4F5C\u8005\u6216\u7248\u672C\u65E0\u6548");
      if (entry.correctionKind === "WIDTH") {
        if (!isCardWidth(entry.correctionWidth) || entry.correction !== void 0 || entry.content !== "") fail2("\u5BBD\u5EA6\u8C03\u6574\u987B\u4E3A 320\u20132400 \u7684\u6574\u6570\uFF0C\u4E14\u4E0D\u80FD\u5939\u5E26\u6B63\u6587\u66F4\u6B63");
        correctionWidth = entry.correctionWidth;
      } else {
        const edit = entry.correction;
        if (entry.correctionKind !== void 0 || entry.correctionWidth !== void 0 || !object3(edit) || !["body", "title"].includes(edit.field) || typeof edit.baseContent !== "string" || edit.baseContent.length > 1e6 || !["complete", "partial", "unknown"].includes(edit.baseStatus)) fail2("\u672C\u5730\u66F4\u6B63\u57FA\u7840\u5B57\u6BB5\u6216\u7C7B\u578B\u65E0\u6548");
        const targetMessageId = identifier2(edit.targetMessageId, "\u66F4\u6B63\u76EE\u6807");
        correction = {
          field: edit.field,
          targetMessageId,
          baseContent: edit.baseContent,
          baseStatus: edit.baseStatus,
          baseFingerprint: edit.baseFingerprint
        };
        if (correction.baseFingerprint !== correctionFingerprint(targetMessageId, correction.field, correction.baseContent, correction.baseStatus)) fail2("\u672C\u5730\u66F4\u6B63\u57FA\u7840\u5185\u5BB9\u6307\u7EB9\u4E0D\u4E00\u81F4");
      }
    } else if (entry.correction !== void 0 || entry.correctionKind !== void 0 || entry.correctionWidth !== void 0 || entry.authorId !== void 0 || entry.author !== void 0) fail2("\u53EA\u6709\u672C\u5730\u66F4\u6B63\u53EF\u4EE5\u643A\u5E26\u66F4\u6B63\u57FA\u7840\u548C\u72EC\u7ACB\u4F5C\u8005\u5B57\u6BB5");
    return {
      id: id2,
      operationId: identifier2(entry.operationId, "\u672C\u5730\u6D88\u606F\u6240\u5C5E\u64CD\u4F5C"),
      kind: entry.kind,
      ...entry.relationType !== void 0 ? { relationType: entry.relationType } : {},
      createdAt: entry.createdAt,
      sourceMessageId: entry.sourceMessageId,
      targetMessageIds: list(entry.targetMessageIds, "\u672C\u5730\u6D88\u606F\u76EE\u6807"),
      content: entry.content,
      ...entry.title !== void 0 ? { title: entry.title } : {},
      ...entry.targetLayout !== void 0 ? { targetLayout: entry.targetLayout } : {},
      ...correction ? { correction, authorId: LOCAL_AUTHOR.id, author: LOCAL_AUTHOR.name } : {},
      ...correctionWidth !== void 0 ? { correctionKind: "WIDTH", correctionWidth, authorId: LOCAL_AUTHOR.id, author: LOCAL_AUTHOR.name } : {}
    };
  });
  return { format: "gonglun-zhihu-local-operations", version: 3, operations, replyDefinitions, messages };
}
function archiveIdentity(archive) {
  const owner = archive.owner?.id || safeUrl(archive.owner?.url) || "";
  if (archive.activitySource && owner) return `zhihu:${shortHash(JSON.stringify([owner, "source-events", archive.activitySource.scope]))}`;
  const threadFor = (item) => `${item.type}:${item.id}`;
  const itemThreads = new Set(archive.items.flatMap((item) => [threadFor(item), item.id]));
  const orphanThreads = [...new Set(archive.comments.map((comment) => comment.threadId).filter((thread) => !itemThreads.has(thread)))].sort();
  const source = JSON.stringify([
    owner,
    archive.items.map(threadFor).sort(),
    orphanThreads,
    ...archive.activitySource ? [archive.activitySource.scope, archive.activitySource.events.map((event) => event.id).sort()] : []
  ]);
  return `zhihu:${shortHash(source)}`;
}
function sourceParts(input) {
  if (!object3(input)) return fail2("\u4E0D\u662F\u53EF\u9605\u89C8\u7684\u77E5\u4E4E\u6587\u4EF6");
  let candidate = input, overrides = createOverrides(), view = input.view, local;
  if (isZhihuViewingData(input)) {
    candidate = input.zhihu.archive;
    overrides = input.zhihu.overrides;
    local = input.zhihu.localOperations;
  } else if (input.format === "gonglun-zhihu-reviewed") {
    if (![1, 2, 3, 4, 5].includes(input.version)) fail2("\u4E0D\u652F\u6301\u7684\u77E5\u4E4E\u6574\u7406\u6587\u4EF6\u7248\u672C");
    if (input.version >= 3 && input.localOperations === void 0) fail2("\u65B0\u7248\u6574\u7406\u6587\u4EF6\u7F3A\u5C11\u672C\u5730\u64CD\u4F5C\u8BB0\u5F55");
    candidate = input.archive;
    overrides = input.overrides;
    local = input.localOperations;
  }
  const archive = validateArchive(candidate);
  const reviewed = materializeRelations(archive, overrides);
  if (reviewed.relations.some((row) => row.source === "manual" && row.needsReview)) fail2("\u4EBA\u5DE5\u56DE\u590D\u5173\u7CFB\u5305\u542B\u7F3A\u5931\u76EE\u6807\u6216\u5FAA\u73AF\uFF0C\u8BF7\u5148\u4FEE\u590D\u539F\u6574\u7406\u6587\u4EF6");
  view = validateView(view);
  return { ...reviewed, localOperations: validateLocalOperations(local), view };
}
function validateView(value) {
  if (value === void 0) return void 0;
  if (!object3(value) || !(value.username === null || typeof value.username === "string") || !["list", "graph"].includes(value.mode) || !object3(value.messageFilter) || typeof value.messageFilter.hideSettlement !== "boolean" || typeof value.messageFilter.hideJoin !== "boolean" || !Array.isArray(value.cleanFilters) || !(value.classificationId === null || typeof value.classificationId === "string")) return fail2("\u9605\u89C8\u8BBE\u7F6E\u683C\u5F0F\u65E0\u6548");
  if (!isHomeFilterMode(value.homeFilter)) fail2("\u9605\u89C8\u8BBE\u7F6E\u683C\u5F0F\u65E0\u6548");
  const messageTypes = /* @__PURE__ */ new Set(["CONTENT", "RELATION", ...CLEAN_MESSAGE_TYPES.map(([type]) => type)]);
  const nonnegative = (entry) => typeof entry === "number" && Number.isFinite(entry) && entry >= 0;
  for (const rule of value.cleanFilters) {
    if (!object3(rule) || typeof rule.id !== "string") fail2("\u9605\u89C8\u8BBE\u7F6E\u683C\u5F0F\u65E0\u6548");
    const filter = rule;
    const valid = filter.kind === "sender" ? typeof filter.username === "string" : filter.kind === "tag" ? typeof filter.tagType === "string" && nonnegative(filter.minCount) : filter.kind === "stake" ? nonnegative(filter.minAmount) && (filter.side === void 0 || ["PRO", "CON"].includes(filter.side)) : filter.kind === "rounds" ? nonnegative(filter.minRounds) : filter.kind === "participants" ? nonnegative(filter.minCount) : filter.kind === "relationType" ? typeof filter.relationType === "string" : filter.kind === "messageType" ? Array.isArray(filter.messageTypes) && filter.messageTypes.length > 0 && filter.messageTypes.every((type) => typeof type === "string" && messageTypes.has(type)) : filter.kind === "time" ? typeof filter.from === "string" && typeof filter.to === "string" && !!(filter.from || filter.to) && (!filter.from || Number.isFinite(Date.parse(filter.from))) && (!filter.to || Number.isFinite(Date.parse(filter.to))) && (!filter.from || !filter.to || Date.parse(filter.from) <= Date.parse(filter.to)) : false;
    if (!valid) fail2("\u9605\u89C8\u8BBE\u7F6E\u683C\u5F0F\u65E0\u6548");
  }
  return value;
}
function sourceWarnings(archive) {
  const warnings = /* @__PURE__ */ new Set();
  let omitted = 0;
  const add = (value) => {
    if (warnings.has(value)) return;
    if (warnings.size < 200) warnings.add(value);
    else omitted++;
  };
  const issueTexts = (value, label) => {
    if (!Array.isArray(value)) return;
    for (const issue of value) {
      const text2 = typeof issue === "string" ? issue : object3(issue) ? typeof issue.message === "string" && issue.message.trim() ? issue.message : typeof issue.reason === "string" && issue.reason.trim() ? issue.reason : typeof issue.code === "string" ? issue.code : "" : "";
      if (text2.trim()) add(`${label}\uFF1A${text2}`);
    }
  };
  if (archive.activitySource) {
    const source = archive.activitySource, label = source.scope === "collections" ? "\u6536\u85CF" : "\u52A8\u6001";
    add(`\u672C\u6587\u4EF6\u91C7\u96C6\u7684\u662F${label}\u6765\u6E90\uFF0C\u76EE\u6807\u5185\u5BB9\u53EF\u80FD\u7531\u4ED6\u4EBA\u521B\u4F5C\uFF1B\u884C\u4E3A\u4EBA\u3001\u76EE\u6807\u4F5C\u8005\u5206\u522B\u4FDD\u7559\uFF0C\u4E0D\u628A\u6536\u85CF\u6216\u8D5E\u540C\u884C\u4E3A\u8F6C\u6362\u4E3A\u516C\u8BBA\u8868\u6001\u3002`);
    add(source.coverage.pagesComplete ? "\u672C\u8F6E\u53EF\u8BBF\u95EE\u7684\u6765\u6E90\u5206\u9875\u5DF2\u7ED3\u675F\uFF1B\u8FD9\u4E0D\u8BC1\u660E\u5305\u542B\u5168\u90E8\u5386\u53F2\u3001\u5DF2\u5220\u9664\u6216\u4E0D\u53EF\u8BBF\u95EE\u8BB0\u5F55\u3002" : "\u6765\u6E90\u5206\u9875\u5C1A\u672A\u786E\u8BA4\u5168\u90E8\u7ED3\u675F\uFF0C\u4E8B\u4EF6\u6570\u91CF\u4E0D\u4EE3\u8868\u5168\u90E8\u5386\u53F2\u3002");
    if (source.coverage.reason) add(`\u6765\u6E90\u91C7\u96C6\u8BF4\u660E\uFF1A${source.coverage.reason}`);
    if (source.unparsedRecords.length) add(`${source.unparsedRecords.length} \u6761\u6765\u6E90\u8BB0\u5F55\u5C1A\u672A\u9002\u914D\uFF0C\u539F\u59CB\u8BC1\u636E\u4FDD\u7559\u5728\u6587\u4EF6\u4E2D\uFF0C\u672A\u8865\u5199\u4E8B\u4EF6\u6216\u76EE\u6807\u6B63\u6587\u3002`);
  }
  let partialBodies = 0, unconfirmedBodies = 0, partialComments = 0, unconfirmedComments = 0;
  for (const item of archive.items) {
    const state = object3(item.completeness) ? item.completeness : {};
    if (state.body === "partial") partialBodies++;
    else if (state.body !== "complete") unconfirmedBodies++;
    if (state.comments === "partial") partialComments++;
    else if (state.comments !== "complete") unconfirmedComments++;
  }
  if (partialBodies) add(`\u539F\u6587\u4EF6\u6807\u8BB0 ${partialBodies} \u6761\u4F5C\u54C1\u7684\u6B63\u6587\u91C7\u96C6\u4E3A\u90E8\u5206\uFF0C\u4E0D\u80FD\u636E\u6B64\u786E\u8BA4\u5DF2\u53D6\u5F97\u5B8C\u6574\u6B63\u6587\u3002`);
  if (unconfirmedBodies) add(`\u539F\u6587\u4EF6\u4E2D ${unconfirmedBodies} \u6761\u4F5C\u54C1\u7684\u6B63\u6587\u5B8C\u6574\u6027\u672A\u786E\u8BA4\u3002`);
  if (partialComments) add(`\u539F\u6587\u4EF6\u6807\u8BB0 ${partialComments} \u4E2A\u4F5C\u54C1\u7684\u8BC4\u8BBA\u91C7\u96C6\u4E3A\u90E8\u5206\uFF0C\u5DF2\u4FDD\u5B58\u6761\u6570\u4E0D\u4EE3\u8868\u539F\u7AD9\u5168\u90E8\u8BC4\u8BBA\u3002`);
  if (unconfirmedComments) add(`\u539F\u6587\u4EF6\u4E2D ${unconfirmedComments} \u4E2A\u4F5C\u54C1\u7684\u8BC4\u8BBA\u5B8C\u6574\u6027\u672A\u786E\u8BA4\uFF0C\u5DF2\u4FDD\u5B58\u6761\u6570\u4E0D\u4EE3\u8868\u539F\u7AD9\u5168\u90E8\u8BC4\u8BBA\u3002`);
  const captures = Array.isArray(archive.captures) ? archive.captures.filter(object3) : [];
  const coverages = captures.map((capture) => capture.coverage).filter(object3);
  const lastScope = [...coverages].reverse().find((coverage) => coverage.scope === "account" || coverage.scope === "selected-items");
  const latestCoverage = coverages.at(-1);
  if (lastScope?.scope === "selected-items") add("\u539F\u6587\u4EF6\u6700\u8FD1\u58F0\u660E\u7684\u91C7\u96C6\u8303\u56F4\u4EC5\u4E3A\u9009\u5B9A\u4F5C\u54C1\uFF0C\u4E0D\u4EE3\u8868\u5168\u8D26\u53F7\u5907\u4EFD\u3002");
  else if (!(lastScope?.scope === "account" && lastScope.complete === true && lastScope.hasMore === false)) add("\u539F\u6587\u4EF6\u672A\u786E\u8BA4\u5DF2\u5B8C\u6210\u5168\u8D26\u53F7\u91C7\u96C6\uFF0C\u4E0D\u58F0\u660E\u4E3A\u6574\u4E2A\u8D26\u53F7\u7684\u5B8C\u6574\u5907\u4EFD\u3002");
  for (const coverage of new Set([lastScope, latestCoverage].filter((value) => !!value))) {
    const scopeNames = { account: "\u8D26\u53F7", "selected-items": "\u9009\u5B9A\u4F5C\u54C1", collection: "\u4F5C\u54C1\u5217\u8868", thread: "\u4F5C\u54C1\u8BA8\u8BBA", "root-comments": "\u9876\u5C42\u8BC4\u8BBA", "child-comments": "\u697C\u4E2D\u697C" };
    const scope = typeof coverage.scope === "string" ? Object.hasOwn(scopeNames, coverage.scope) ? scopeNames[coverage.scope] : coverage.scope : "\u672A\u6CE8\u660E";
    if (coverage.complete === false || coverage.hasMore === true || coverage.state === "partial") add(`\u539F\u6587\u4EF6\u91C7\u96C6\u8303\u56F4 ${scope} \u5C1A\u672A\u5B8C\u6210\u6216\u4ECD\u6709\u540E\u7EED\u5185\u5BB9\u3002`);
    if (typeof coverage.reason === "string" && coverage.reason.trim()) add(`\u539F\u6587\u4EF6\u91C7\u96C6\u8303\u56F4 ${scope} \u7684\u8BF4\u660E\uFF1A${coverage.reason}`);
    for (const [field, label] of [["pendingCount", "\u5F85\u91C7\u96C6\u6570"], ["missingCount", "\u7F3A\u5931\u6570"]]) {
      const count = coverage[field];
      if (typeof count === "number" && Number.isSafeInteger(count) && count > 0) add(`\u539F\u6587\u4EF6\u91C7\u96C6\u8303\u56F4 ${scope} \u62A5\u544A${label}\uFF1A${count}\u3002`);
    }
  }
  issueTexts(archive.issues, "\u539F\u6587\u4EF6\u95EE\u9898\u8BB0\u5F55");
  for (const item of archive.items) {
    const label = `\u4F5C\u54C1 ${canonicalThread(item)}`;
    const state = object3(item.completeness) ? item.completeness : {};
    if (typeof state.reason === "string" && state.reason.trim()) add(`${label} \u7684\u5B8C\u6574\u6027\u8BF4\u660E\uFF1A${state.reason}`);
    issueTexts(item.issues, `${label} \u7684\u95EE\u9898\u8BB0\u5F55`);
  }
  for (const comment of archive.comments) issueTexts(comment.issues, `\u8BC4\u8BBA ${comment.threadId}/${comment.sourceId || comment.id} \u7684\u95EE\u9898\u8BB0\u5F55`);
  for (const capture of captures) issueTexts(capture.issues, "\u91C7\u96C6\u8FC7\u7A0B\u95EE\u9898\u8BB0\u5F55\uFF08\u542B\u5386\u53F2\u8BB0\u5F55\uFF09");
  if (omitted) warnings.add(`\u5176\u4F59 ${omitted} \u6761\u95EE\u9898\u63D0\u793A\u672A\u5728\u9762\u677F\u5C55\u5F00\uFF0C\u5B8C\u6574\u8BB0\u5F55\u4ECD\u4FDD\u5B58\u5728\u539F\u6587\u4EF6\u4E2D\u3002`);
  return [...warnings];
}
function prepareZhihuForViewing(input) {
  const { archive, overrides, relations: relations2, localOperations, view } = sourceParts(cloneViewingSource(input));
  const messages = [], projectedRelations = [];
  const byMessageId = {};
  const users = /* @__PURE__ */ new Map();
  const warnings = ["\u672C\u5730\u77E5\u4E4E\u8D44\u6599\uFF0C\u4EC5\u4F9B\u9605\u89C8\uFF1B\u539F\u7AD9\u5185\u5BB9\u672A\u7ECF\u5E73\u53F0\u8BA4\u8BC1\u3002\u4EBA\u5DE5\u6574\u7406\u4E0E\u539F\u59CB\u8BC1\u636E\u5206\u522B\u4FDD\u7559\u3002", ...sourceWarnings(archive)];
  const rows = new Map(relations2.map((row) => [key(row.threadId, row.commentId), row]));
  const aliases = /* @__PURE__ */ new Map();
  const threads = new Set(archive.comments.map((comment) => comment.threadId));
  const itemsByThread = /* @__PURE__ */ new Map();
  const rawItemCounts = /* @__PURE__ */ new Map();
  for (const item of archive.items) rawItemCounts.set(item.id, (rawItemCounts.get(item.id) || 0) + 1);
  for (const item of archive.items) {
    itemsByThread.set(canonicalThread(item), item);
    if (rawItemCounts.get(item.id) === 1) itemsByThread.set(item.id, item);
  }
  for (const comment of archive.comments) {
    const id2 = commentId(comment.threadId, comment.sourceId || comment.id);
    aliases.set(key(comment.threadId, comment.id), id2);
    aliases.set(key(comment.threadId, comment.sourceId || comment.id), id2);
  }
  function authorship(record2, id2) {
    const author = record2.author?.name || "\u4F5C\u8005\u672A\u63D0\u4F9B";
    const authorKey = record2.author?.id ? `id:${record2.author.id}` : safeUrl(record2.author?.url) ? `url:${safeUrl(record2.author?.url)}` : `record:${id2}`;
    const authorId = `zhihu:author:${encodeURIComponent(authorKey)}`;
    return { author, authorId };
  }
  function append(record2, id2, content, metadata2) {
    const { author, authorId } = authorship(record2, id2);
    if (!users.has(authorId)) users.set(authorId, { id: authorId, username: author, createdAt: "" });
    const createdAt = exactTime(record2.createdAt);
    const parts = [{ id: "body", type: "text", text: content }];
    const message = { id: id2, sequence: messages.length + 1, kind: "TEXT", contentType: "TEXT", content, createdAt, authorId, author, revision: 1, parts };
    messages.push(message);
    byMessageId[id2] = metadata2;
  }
  function appendRelation(input2) {
    const { id: id2, type, sourceMessageId, targets, author, authorId, createdAt } = input2;
    const targetRefs = targets.map((messageId) => ({ kind: "message", messageId }));
    const roles = type === "CLASSIFY" ? { members: targets.map((messageId, index) => ({ id: `member-${index}`, reference: { messageId } })) } : {
      ...sourceMessageId ? { source: [{ id: "source", reference: { messageId: sourceMessageId } }] } : {},
      target: targets.map((messageId, index) => ({ id: `target-${index}`, reference: { messageId } }))
    };
    const parts = [
      ...input2.content !== void 0 ? [{ id: "body", type: "text", text: input2.content }] : [],
      { id: "relation", type: "relation", relation: type.toLowerCase(), roles }
    ];
    if (type === "CLASSIFY") parts.push({ id: "source-fields", type: "data", value: { title: input2.meta.kind === "question" ? input2.meta.questionTitle || "" : input2.title || "" } });
    const payload = {
      source: "zhihu-local-view",
      label: input2.label,
      note: input2.label,
      ...input2.title !== void 0 ? { title: input2.title } : {},
      ...type === "CLASSIFY" ? { separateTitle: true } : {}
    };
    const sequence = messages.length + 1;
    const supersededBy = input2.supersededBy || null;
    const record2 = { id: id2, sequence, revision: 1, parts, relationType: type, sourceMessageId, targetRefs, payload, createdAt, authorId, author, supersededBy };
    projectedRelations.push(record2);
    messages.push({ ...record2, kind: "RELATION", contentType: "TEXT", content: input2.content ?? "", relationPayload: payload });
    users.set(authorId, { id: authorId, username: author, createdAt: "" });
    byMessageId[id2] = input2.meta;
  }
  const metadata = (record2, kind, threadId, sourceUrl) => ({
    kind,
    threadId,
    sourceId: record2.id || "",
    sourceUrl,
    authorName: record2.author?.name || "\u4F5C\u8005\u672A\u63D0\u4F9B",
    createdAt: typeof record2.createdAt === "string" ? record2.createdAt : null,
    createdAtText: record2.createdAtText || (exactTime(record2.createdAt) ? null : record2.createdAt) || null,
    sourceLabels: [...record2.sourceLabels || []]
  });
  for (const item of archive.items) {
    const threadId = threads.has(canonicalThread(item)) ? canonicalThread(item) : threads.has(item.id) && rawItemCounts.get(item.id) === 1 ? item.id : canonicalThread(item);
    append(item, itemId(item), item.type === "answer" ? item.text : [item.title, item.text].filter(Boolean).join("\n\n"), metadata(item, "item", threadId, safeUrl(item.url)));
  }
  const sourceComments = /* @__PURE__ */ new Map();
  for (const comment of archive.comments) {
    const sourceId = comment.sourceId || comment.id;
    const relation = rows.get(key(comment.threadId, sourceId));
    const item = itemsByThread.get(comment.threadId);
    const info = { ...metadata(comment, "comment", comment.threadId, safeUrl(item?.url)), sourceId, relation };
    append(comment, commentId(comment.threadId, sourceId), comment.text, info);
    sourceComments.set(key(comment.threadId, sourceId), comment);
  }
  const originalRows = new Map(getRelations(archive).map((row) => [key(row.threadId, row.commentId), row]));
  const revisionIndex = new Map(overrides.revisions.map((revision) => [revision.id, revision]));
  function definition(row, observation) {
    const comment = observation || sourceComments.get(key(row.threadId, row.commentId));
    if (!comment || row.source === "unknown") return null;
    const item = itemsByThread.get(row.threadId);
    const targets = row.effectiveParentCommentIds.length ? row.effectiveParentCommentIds.flatMap((parent) => aliases.get(key(row.threadId, parent)) || []) : item ? [itemId(item)] : [];
    if (!targets.length || targets.length !== row.effectiveParentCommentIds.length && row.effectiveParentCommentIds.length) return null;
    const sourceMessageId = commentId(row.threadId, row.commentId);
    let revision = row.revisionId ? revisionIndex.get(row.revisionId) : void 0;
    const visited = /* @__PURE__ */ new Set();
    while (revision?.undoOfBatchId) {
      if (visited.has(revision.id)) fail2("\u64A4\u9500\u8BB0\u5F55\u5305\u542B\u5FAA\u73AF\u7248\u672C\u5F15\u7528");
      visited.add(revision.id);
      if (!revision.restoredFromRevisionId) {
        if (revision.action !== "reset") fail2("\u64A4\u9500\u8BB0\u5F55\u7F3A\u5C11\u539F\u56DE\u590D\u7248\u672C");
        revision = void 0;
        break;
      }
      const previous = revisionIndex.get(revision.restoredFromRevisionId);
      if (!previous || previous.threadId !== row.threadId || aliases.get(key(previous.threadId, previous.commentId)) !== sourceMessageId) fail2("\u64A4\u9500\u8BB0\u5F55\u5F15\u7528\u4E86\u5176\u4ED6\u8BC4\u8BBA\u6216\u7F3A\u5931\u7684\u56DE\u590D\u7248\u672C");
      revision = previous;
    }
    if (revision?.action === "set") {
      const restoredParents = revision.parentCommentIds ?? (revision.parentCommentId ? [revision.parentCommentId] : []);
      const restoredTargets = restoredParents.length ? restoredParents.map((parent) => aliases.get(key(row.threadId, parent))) : item ? [itemId(item)] : [];
      if (row.source !== "manual" || JSON.stringify(restoredTargets) !== JSON.stringify(targets)) fail2("\u64A4\u9500\u8BB0\u5F55\u4E0E\u6062\u590D\u7684\u56DE\u590D\u76EE\u6807\u4E0D\u4E00\u81F4");
    } else if (row.source === "manual") fail2("\u4EBA\u5DE5\u56DE\u590D\u7F3A\u5C11\u53EF\u9A8C\u8BC1\u7684\u5173\u7CFB\u7248\u672C");
    const version = revision ? `${revision.id}-${shortHash(JSON.stringify(targets))}` : `original-${shortHash(JSON.stringify([sourceMessageId, targets]))}`;
    const id2 = `zhihu:reply:${encodeURIComponent(row.threadId)}:${encodeURIComponent(row.commentId)}:${encodeURIComponent(version)}`;
    const originalAuthor = authorship(comment, sourceMessageId);
    return {
      id: id2,
      threadId: row.threadId,
      commentId: row.commentId,
      sourceMessageId,
      targetMessageIds: targets,
      source: row.source,
      method: row.method,
      ...revision ? { revisionId: revision.id } : {},
      createdAt: row.source === "manual" ? revision?.createdAt || "" : exactTime(comment.createdAt),
      authorId: row.source === "manual" ? LOCAL_AUTHOR.id : originalAuthor.authorId,
      author: row.source === "manual" ? LOCAL_AUTHOR.name : originalAuthor.author
    };
  }
  const currentDefinitions = relations2.flatMap((row) => definition(row) || []);
  const knownDefinitions = new Map(currentDefinitions.map((value) => [value.id, value]));
  for (const saved of localOperations.replyDefinitions) {
    const original = originalRows.get(key(saved.threadId, saved.commentId));
    if (!original) fail2("\u672C\u5730\u56DE\u590D\u7248\u672C\u5F15\u7528\u4E86\u4E0D\u5B58\u5728\u7684\u8BC4\u8BBA");
    let row = original;
    if (saved.revisionId) {
      const revision = revisionIndex.get(saved.revisionId) || fail2("\u672C\u5730\u56DE\u590D\u7248\u672C\u7F3A\u5C11\u5BF9\u5E94\u5173\u7CFB\u8C03\u6574\u8BB0\u5F55");
      if (revision.threadId !== saved.threadId || aliases.get(key(revision.threadId, revision.commentId)) !== saved.sourceMessageId) fail2("\u672C\u5730\u56DE\u590D\u7248\u672C\u4E0E\u539F\u6709\u8C03\u6574\u8BB0\u5F55\u4E0D\u4E00\u81F4");
      if (revision.action === "set") {
        const parentIds2 = revision.parentCommentIds ?? (revision.parentCommentId ? [revision.parentCommentId] : []);
        row = {
          ...row,
          revisionId: revision.id,
          source: "manual",
          method: revision.method || "manual",
          effectiveParentCommentIds: parentIds2,
          effectiveParentCommentId: parentIds2.length === 1 ? parentIds2[0] : null
        };
      } else row = { ...row, revisionId: revision.id };
    }
    let expected = definition(row);
    const matches = (candidate) => !!candidate && JSON.stringify(candidate) === JSON.stringify(saved);
    if (!matches(expected) && saved.source === "original") {
      const source = sourceComments.get(key(saved.threadId, saved.commentId));
      const versions = Array.isArray(source.versions) ? source.versions : [];
      for (const version of versions) {
        if (!object3(version) || version.threadId !== saved.threadId || typeof version.id !== "string" || (version.sourceId || version.id) !== saved.commentId) continue;
        try {
          validateFields(version);
          const observation = version;
          const historical = getRelations({ comments: archive.comments.map((comment) => comment === source ? observation : comment) }).find((candidate2) => candidate2.threadId === saved.threadId && candidate2.commentId === saved.commentId);
          if (!historical) continue;
          const candidate = definition({ ...historical, ...saved.revisionId ? { revisionId: saved.revisionId } : {} }, observation);
          if (matches(candidate)) {
            expected = candidate;
            break;
          }
        } catch {
        }
      }
    }
    if (!matches(expected)) fail2("\u672C\u5730\u56DE\u590D\u7248\u672C\u4E0E\u539F\u59CB\u8BC4\u8BBA\u6216\u5173\u7CFB\u76EE\u6807\u4E0D\u4E00\u81F4");
    knownDefinitions.set(saved.id, expected);
  }
  const latestStances = /* @__PURE__ */ new Map();
  const stanceId2 = (operation, target) => `zhihu:local:${encodeURIComponent(operation.id)}:${shortHash(target)}`;
  for (const operation of localOperations.operations) {
    if (operation.mode) continue;
    if (!["REPLY", "AGREE", "DISAGREE"].includes(operation.type)) fail2("\u65E7\u7248\u672C\u64CD\u4F5C\u5305\u542B\u4E0D\u652F\u6301\u7684\u672C\u5730\u7EC4\u7EC7");
    const targets = operation.targetRelationIds.map((id2) => knownDefinitions.get(id2) || fail2("\u672C\u5730\u8D5E\u53CD\u64CD\u4F5C\u5FC5\u987B\u6307\u5411\u53EF\u9A8C\u8BC1\u7684\u56DE\u590D\u5173\u7CFB\uFF0C\u4E0D\u80FD\u6307\u5411\u8BC4\u8BBA\u6216\u95EE\u9898\u6B63\u6587"));
    const selectedThreads = new Set(targets.map((target) => target.threadId));
    if (selectedThreads.size !== 1) fail2("\u672C\u5730\u64CD\u4F5C\u4E0D\u80FD\u8DE8\u4F5C\u54C1\u8FDE\u63A5\u56DE\u590D\u5173\u7CFB");
    for (const id2 of operation.sourceMessageIds) if (byMessageId[id2]?.kind !== "comment" || !selectedThreads.has(byMessageId[id2].threadId)) fail2("\u672C\u5730\u64CD\u4F5C\u7684\u8BF4\u660E\u6765\u6E90\u4E0D\u662F\u540C\u4E00\u4F5C\u54C1\u7684\u8BC4\u8BBA");
    if (operation.type === "REPLY") {
      if (!operation.overrideRevisionIds?.length || operation.overrideRevisionIds.some((id2) => !revisionIndex.has(id2)) || operation.overrideRevisionIds.length !== targets.length || targets.some((target) => target.source !== "manual" || !target.revisionId || !operation.overrideRevisionIds.includes(target.revisionId)) || operation.sourceMessageIds.length !== targets.length || targets.some((target) => !operation.sourceMessageIds.includes(target.sourceMessageId))) fail2("\u672C\u5730\u56DE\u590D\u64CD\u4F5C\u7F3A\u5C11\u5BF9\u5E94\u5173\u7CFB\u8C03\u6574\u8BB0\u5F55");
    } else {
      if (operation.overrideRevisionIds !== void 0) fail2("\u672C\u5730\u8D5E\u53CD\u8BB0\u5F55\u4E0D\u80FD\u5939\u5E26\u56DE\u590D\u4FEE\u8BA2");
      for (const target of operation.targetRelationIds) latestStances.set(target, { operation, messageId: stanceId2(operation, target) });
    }
  }
  const replyRelations = currentDefinitions.map((value) => ({ ...value, current: true, active: latestStances.get(value.id)?.operation.type !== "DISAGREE" }));
  for (const reply of replyRelations) {
    const row = rows.get(key(reply.threadId, reply.commentId));
    const source = byMessageId[reply.sourceMessageId];
    appendRelation({
      id: reply.id,
      type: "REPLY",
      sourceMessageId: reply.sourceMessageId,
      targets: reply.targetMessageIds,
      author: reply.author,
      authorId: reply.authorId,
      createdAt: reply.createdAt,
      label: reply.source === "original" ? "\u539F\u7AD9\u56DE\u590D" : reply.method === "sequence" ? "\u672C\u5730\u6309\u987A\u5E8F\u6574\u7406" : "\u672C\u5730\u56DE\u590D",
      meta: {
        ...source,
        kind: "reply",
        sourceId: reply.id,
        authorName: reply.author,
        createdAt: reply.createdAt || null,
        createdAtText: reply.source === "manual" ? null : source.createdAtText,
        sourceLabels: [],
        sourceMessageId: reply.sourceMessageId,
        targetMessageIds: reply.targetMessageIds,
        active: reply.active,
        relation: row
      }
    });
  }
  const currentReplyIds = new Set(replyRelations.map((reply) => reply.id));
  for (const operation of localOperations.operations) {
    if (operation.mode || operation.type === "REPLY") continue;
    if (operation.type !== "AGREE" && operation.type !== "DISAGREE") continue;
    for (const target of operation.targetRelationIds) {
      if (!currentReplyIds.has(target)) continue;
      const reply = knownDefinitions.get(target);
      const id2 = stanceId2(operation, target), latest = latestStances.get(target);
      appendRelation({
        id: id2,
        type: operation.type,
        sourceMessageId: null,
        targets: [target],
        content: operation.note || void 0,
        author: LOCAL_AUTHOR.name,
        authorId: LOCAL_AUTHOR.id,
        createdAt: operation.createdAt,
        label: operation.type === "AGREE" ? "\u672C\u5730\u8D5E\u540C\u56DE\u590D\u5173\u7CFB" : "\u672C\u5730\u53CD\u5BF9\u56DE\u590D\u5173\u7CFB",
        supersededBy: id2 === latest.messageId ? null : latest.messageId,
        meta: {
          kind: "local-operation",
          threadId: reply.threadId,
          sourceId: operation.id,
          sourceUrl: null,
          authorName: LOCAL_AUTHOR.name,
          createdAt: operation.createdAt,
          createdAtText: null,
          sourceLabels: [],
          targetMessageIds: [target],
          active: id2 === latest.messageId
        }
      });
    }
  }
  const questions = new Map((archive.questions || []).map((question) => [question.id, question]));
  const primaryIds = new Set(questions.keys());
  const questionRank = (question) => typeof question.text === "string" ? object3(question.completeness) && question.completeness.body === "complete" ? 2 : 1 : 0;
  for (const item of archive.items) if (item.type === "answer" && item.question?.id) {
    const previous = questions.get(item.question.id);
    if (!previous || !primaryIds.has(item.question.id) && questionRank(item.question) > questionRank(previous)) questions.set(item.question.id, item.question);
  }
  for (const item of archive.items) if (item.type === "answer" && item.question && !item.question.id)
    warnings.push(`\u4F5C\u54C1 ${canonicalThread(item)} \u7684\u95EE\u9898\u7F16\u53F7\u672A\u53D6\u5F97\uFF0C\u672A\u6309\u6807\u9898\u731C\u6D4B\u5F52\u7C7B\u3002`);
  const questionMembers = /* @__PURE__ */ new Set(), questionCategories = [];
  for (const question of questions.values()) {
    if (!question.id) continue;
    const answers = archive.items.filter((item) => item.type === "answer" && item.question?.id === question.id);
    if (!answers.length) continue;
    const ownedThreads = new Set(answers.flatMap((item) => [canonicalThread(item), ...rawItemCounts.get(item.id) === 1 ? [item.id] : []]));
    const memberIds = messages.filter((message) => !message.supersededBy && ownedThreads.has(byMessageId[message.id]?.threadId)).map((message) => message.id);
    const id2 = questionMessageId(question.id), known = typeof question.text === "string" && (question.text.length > 0 || object3(question.completeness) && question.completeness.body === "complete");
    const questionTitle = typeof question.title === "string" ? question.title : null;
    const titleCompleteness = object3(question.completeness) && ["complete", "partial", "unknown"].includes(question.completeness.title) ? question.completeness.title : "unknown";
    const descriptionCompleteness = known && object3(question.completeness) && ["complete", "partial"].includes(question.completeness.body) ? question.completeness.body : "unknown";
    const info = { ...metadata(question, "question", `question:${question.id}`, safeUrl(question.url)), questionTitle, titleCompleteness, descriptionKnown: known, descriptionCompleteness };
    const { author, authorId } = authorship(question, id2);
    appendRelation({
      id: id2,
      type: "CLASSIFY",
      sourceMessageId: null,
      targets: memberIds,
      content: known ? question.text : "",
      title: questionTitle ?? (titleCompleteness === "complete" ? "" : "\u95EE\u9898\u6807\u9898\u672A\u53D6\u5F97"),
      label: "\u539F\u7AD9\u95EE\u9898",
      author,
      authorId,
      createdAt: exactTime(question.createdAt),
      meta: info
    });
    questionCategories.push(id2);
    for (const member of memberIds) questionMembers.add(member);
    if (!known) warnings.push(`\u95EE\u9898 ${question.id} \u7684\u63CF\u8FF0\u672A\u53D6\u5F97\uFF1B\u5206\u7C7B\u6B63\u6587\u7559\u7A7A\u4E0D\u4EE3\u8868\u539F\u7AD9\u63CF\u8FF0\u4E3A\u7A7A\u3002`);
    else if (!object3(question.completeness) || question.completeness.body !== "complete") warnings.push(`\u95EE\u9898 ${question.id} \u7684\u63CF\u8FF0\u5B8C\u6574\u6027\u672A\u786E\u8BA4\u3002`);
  }
  function appendNavigation(id2, title, targets, options = {}) {
    appendRelation({
      id: id2,
      type: "CLASSIFY",
      sourceMessageId: null,
      targets: [...new Set(targets)],
      content: options.content ?? "",
      title,
      label: "\u6309\u5DF2\u91C7\u96C6\u8D44\u6599\u751F\u6210\u7684\u9605\u89C8\u5206\u7C7B",
      author: CATEGORY_AUTHOR.name,
      authorId: CATEGORY_AUTHOR.id,
      createdAt: "",
      meta: {
        kind: options.kind ?? "source-category",
        threadId: `navigation:${id2}`,
        sourceId: options.sourceId ?? id2,
        sourceUrl: options.sourceUrl ?? null,
        authorName: CATEGORY_AUTHOR.name,
        createdAt: null,
        createdAtText: null,
        sourceLabels: options.sourceLabels ?? [],
        ...archive.activitySource ? { activityScope: archive.activitySource.scope } : {}
      }
    });
  }
  const discussionMembers = /* @__PURE__ */ new Map();
  for (const message of messages) {
    if (message.supersededBy) continue;
    const item = itemsByThread.get(byMessageId[message.id]?.threadId);
    if (item) {
      const key2 = canonicalThread(item), members = discussionMembers.get(key2) ?? [];
      members.push(message.id);
      discussionMembers.set(key2, members);
    }
  }
  const articleCategories = /* @__PURE__ */ new Map(), articleMembers = /* @__PURE__ */ new Set();
  for (const item of archive.items) if (item.type === "article") {
    const id2 = `zhihu:article:${encodeURIComponent(item.id)}`, members = discussionMembers.get(canonicalThread(item)) ?? [itemId(item)];
    const firstParagraph = item.text.split(/\r?\n+/u).find((paragraph) => paragraph.trim().length > 0) ?? "";
    appendNavigation(id2, item.title ?? "\u6587\u7AE0\uFF08\u6807\u9898\u672A\u53D6\u5F97\uFF09", members, {
      content: firstParagraph,
      sourceId: item.id,
      sourceUrl: safeUrl(item.url),
      sourceLabels: [...item.sourceLabels ?? []]
    });
    articleCategories.set(item.id, id2);
    for (const member of members) articleMembers.add(member);
  }
  const membersByType = /* @__PURE__ */ new Map();
  for (const item of archive.items) if (!membersByType.has(item.type)) membersByType.set(item.type, []);
  membersByType.get("answer")?.push(...questionCategories);
  membersByType.get("article")?.push(...articleCategories.values());
  for (const message of messages) {
    if (message.supersededBy || questionMembers.has(message.id) || articleMembers.has(message.id)) continue;
    const item = itemsByThread.get(byMessageId[message.id]?.threadId);
    if (item) membersByType.get(item.type).push(message.id);
  }
  for (const { type, title } of TYPE_CATEGORIES) {
    const targets = membersByType.get(type);
    if (!targets) continue;
    appendRelation({
      id: `zhihu:type:${type}`,
      type: "CLASSIFY",
      sourceMessageId: null,
      targets,
      title,
      label: "\u6309\u539F\u7AD9\u5185\u5BB9\u7C7B\u578B\u751F\u6210\u7684\u9605\u89C8\u5206\u7C7B",
      author: CATEGORY_AUTHOR.name,
      authorId: CATEGORY_AUTHOR.id,
      createdAt: "",
      meta: {
        kind: "type-category",
        threadId: `type:${type}`,
        sourceId: type,
        sourceUrl: null,
        authorName: CATEGORY_AUTHOR.name,
        createdAt: null,
        createdAtText: null,
        sourceLabels: []
      }
    });
  }
  if (archive.activitySource) {
    let contentPaths = function(parentId, events) {
      const selectedItems = /* @__PURE__ */ new Map();
      for (const event of events) {
        const item = event.target.id && event.target.type ? itemsByThread.get(`${event.target.type}:${event.target.id}`) : void 0;
        if (item) selectedItems.set(canonicalThread(item), item);
      }
      const byAuthor = /* @__PURE__ */ new Map();
      for (const item of selectedItems.values()) {
        const author = item.author, key2 = author?.id ? `id:${author.id}` : safeUrl(author?.url) ? `url:${safeUrl(author?.url)}` : `work:${canonicalThread(item)}`;
        const group = byAuthor.get(key2) ?? { author, items: [] };
        group.items.push(item);
        byAuthor.set(key2, group);
      }
      const children = [];
      for (const [authorKey, group] of byAuthor) {
        const authorId = `zhihu:author-category:${shortHash(JSON.stringify([parentId, authorKey]))}`, typeIds = [];
        for (const { type, title } of TYPE_CATEGORIES) {
          const items = group.items.filter((item) => item.type === type);
          if (!items.length) continue;
          const typeId = `${authorId}:type:${type}`, targets = [], groupedQuestions = /* @__PURE__ */ new Map();
          for (const item of items) {
            if (type === "article") {
              targets.push(articleCategories.get(item.id));
              continue;
            }
            if (type === "answer" && item.question?.id) {
              const subset = groupedQuestions.get(item.question.id) ?? [];
              subset.push(item);
              groupedQuestions.set(item.question.id, subset);
            } else targets.push(...discussionMembers.get(canonicalThread(item)) ?? [itemId(item)]);
          }
          for (const [questionId, answers] of groupedQuestions) {
            const question = questions.get(questionId), id2 = `${typeId}:question:${encodeURIComponent(questionId)}`;
            appendNavigation(
              id2,
              question.title ?? "\u95EE\u9898\u6807\u9898\u672A\u53D6\u5F97",
              answers.flatMap((item) => discussionMembers.get(canonicalThread(item)) ?? [itemId(item)]),
              { sourceId: questionId, sourceUrl: safeUrl(question.url) }
            );
            targets.push(id2);
          }
          appendNavigation(typeId, title, targets, { sourceId: type });
          typeIds.push(typeId);
        }
        appendNavigation(
          authorId,
          group.author?.name || "\u4F5C\u8005\u672A\u63D0\u4F9B",
          typeIds,
          { sourceId: authorKey, sourceUrl: safeUrl(group.author?.url) }
        );
        children.push(authorId);
      }
      const evidenceIds = events.flatMap((event) => evidenceByEvent.get(event.id) ?? []);
      if (evidenceIds.length) {
        const id2 = `${parentId}:evidence`;
        appendNavigation(id2, "\u6765\u6E90\u8BB0\u5F55\u4E0E\u7F3A\u5931\u63D0\u793A", evidenceIds);
        children.push(id2);
      }
      return children;
    };
    const source = archive.activitySource, rootId = `zhihu:source:${source.scope}`;
    const rootMembers = [], evidenceByEvent = /* @__PURE__ */ new Map();
    const currentEvents = source.coverage.currentEventIds ? new Set(source.coverage.currentEventIds) : null;
    const person2 = (value) => value ? { ...value, name: value.name || "" } : null;
    for (const event of source.events) {
      const target = event.target.id && event.target.type ? itemsByThread.get(`${event.target.type}:${event.target.id}`) : void 0;
      const targetId = target ? itemId(target) : null, id2 = `zhihu:event:${source.scope}:${encodeURIComponent(event.id)}`;
      const evidence = activityEvidenceText(event, target, currentEvents ? currentEvents.has(event.id) : null), record2 = { id: event.id, text: evidence.content, author: person2(event.actor), createdAt: event.createdAt, createdAtText: event.createdAtText };
      const info = {
        ...metadata(record2, "activity-event", `source:${source.scope}`, safeUrl(event.sourceUrl)),
        activityScope: source.scope,
        ...targetId ? { targetMessageId: targetId } : {}
      };
      append(record2, id2, evidence.content, info);
      messages.at(-1).parts.push({ id: "source-event", type: "data", value: {
        platform: "zhihu",
        kind: event.kind,
        identity: event.identity,
        sourceId: event.sourceId,
        actor: event.actor,
        verb: event.verb,
        actionText: event.actionText,
        eventType: event.type,
        target: event.target,
        folderId: event.folderId,
        createdAt: event.createdAt,
        createdAtText: event.createdAtText,
        sourceUrl: event.sourceUrl,
        capturedAt: event.capturedAt
      } });
      const members = [id2];
      evidenceByEvent.set(event.id, members);
      if (evidence.missing) warnings.push(`\u6765\u6E90\u4E8B\u4EF6 ${event.id}\uFF1A${evidence.missing}`);
      if (targetId) {
        const referenceId = `zhihu:event-reference:${source.scope}:${encodeURIComponent(event.id)}`;
        appendRelation({
          id: referenceId,
          type: "REFERENCE",
          sourceMessageId: id2,
          targets: [targetId],
          author: CATEGORY_AUTHOR.name,
          authorId: CATEGORY_AUTHOR.id,
          createdAt: "",
          label: "\u9605\u8BFB\u672C\u5730\u76EE\u6807\u539F\u6587\uFF08\u6765\u6E90\u5F15\u7528\uFF0C\u975E\u8868\u6001\uFF09",
          meta: {
            ...info,
            kind: "activity-reference",
            sourceId: event.id,
            authorName: CATEGORY_AUTHOR.name,
            createdAt: null,
            createdAtText: null,
            sourceMessageId: id2,
            targetMessageId: targetId,
            targetMessageIds: [targetId]
          }
        });
        members.push(referenceId);
      }
    }
    if (source.scope === "collections") {
      const folderIds = /* @__PURE__ */ new Set([...source.folders.map((folder) => folder.id), ...source.events.flatMap((event) => event.folderId ? [event.folderId] : [])]);
      for (const folderId of folderIds) {
        const folder = source.folders.find((entry) => entry.id === folderId), id2 = `zhihu:folder:${encodeURIComponent(folderId)}`;
        const members = contentPaths(id2, source.events.filter((event) => event.folderId === folderId));
        if (folder) {
          const record2 = { id: folder.id, text: folder.description || "", author: person2(folder.creator), createdAt: folder.createdAt };
          const { author, authorId } = authorship(record2, id2);
          appendRelation({
            id: id2,
            type: "CLASSIFY",
            sourceMessageId: null,
            targets: members,
            content: folder.description || "",
            title: folder.title || "\u6536\u85CF\u5939\uFF08\u6807\u9898\u672A\u53D6\u5F97\uFF09",
            label: "\u539F\u7AD9\u6536\u85CF\u5939",
            author,
            authorId,
            createdAt: exactTime(folder.createdAt),
            meta: { ...metadata(record2, "source-folder", `folder:${folder.id}`, safeUrl(folder.url) || safeUrl(folder.sourceUrl)), activityScope: source.scope }
          });
        } else {
          appendNavigation(id2, "\u6536\u85CF\u5939\uFF08\u8D44\u6599\u672A\u53D6\u5F97\uFF09", members, { kind: "source-folder", sourceId: folderId });
          warnings.push(`\u6536\u85CF\u5939 ${folderId} \u7684\u8D44\u6599\u672A\u53D6\u5F97\uFF1B\u4FDD\u7559\u5176\u5DF2\u91C7\u96C6\u5185\u5BB9\uFF0C\u672A\u731C\u6D4B\u6536\u85CF\u5939\u540D\u79F0\u3002`);
        }
        rootMembers.push(id2);
      }
      const unfiled = source.events.filter((event) => !event.folderId);
      if (unfiled.length) {
        const id2 = `${rootId}:unfiled`;
        appendNavigation(id2, "\u6536\u85CF\u5939\u5F52\u5C5E\u672A\u53D6\u5F97", contentPaths(id2, unfiled));
        rootMembers.push(id2);
      }
    } else {
      const likeVerbs = /* @__PURE__ */ new Set(["ANSWER_VOTE_UP", "ARTICLE_VOTE_UP", "PIN_VOTE_UP", "PIN_LIKE"]);
      const liked = source.events.filter((event) => likeVerbs.has(event.verb ?? ""));
      const other = source.events.filter((event) => !likeVerbs.has(event.verb ?? ""));
      for (const [key2, title, events] of [["likes", "\u70B9\u8D5E", liked], ["other", "\u5176\u4ED6\u52A8\u6001", other]]) {
        if (!events.length) continue;
        const id2 = `${rootId}:${key2}`;
        appendNavigation(id2, title, contentPaths(id2, events));
        rootMembers.push(id2);
      }
    }
    appendRelation({
      id: rootId,
      type: "CLASSIFY",
      sourceMessageId: null,
      targets: rootMembers,
      title: source.scope === "collections" ? "\u6536\u85CF\u5939" : "\u52A8\u6001",
      content: "\u6309\u5DF2\u91C7\u96C6\u4F5C\u8005\u4E0E\u5185\u5BB9\u7C7B\u578B\u9605\u89C8\u3002\u4EC5\u5305\u542B\u8FD9\u4EFD\u6587\u4EF6\u4E2D\u7684\u4F5C\u54C1\uFF1B\u6765\u6E90\u8BB0\u5F55\u548C\u7F3A\u5931\u63D0\u793A\u5355\u72EC\u4FDD\u7559\u3002",
      label: "\u6765\u6E90\u5185\u5BB9\u76EE\u5F55",
      author: CATEGORY_AUTHOR.name,
      authorId: CATEGORY_AUTHOR.id,
      createdAt: "",
      meta: {
        kind: "source-category",
        threadId: `source:${source.scope}`,
        sourceId: source.scope,
        sourceUrl: null,
        authorName: CATEGORY_AUTHOR.name,
        createdAt: null,
        createdAtText: null,
        sourceLabels: [],
        activityScope: source.scope
      }
    });
  }
  for (const relation of projectedRelations) if (relation.relationType === "CLASSIFY") {
    relation.payload = { ...relation.payload, sourceNavigation: true };
    const message = messages.find((entry) => entry.id === relation.id);
    message.relationPayload = relation.payload;
  }
  const pending = relations2.filter((row) => row.needsReview).length;
  if (pending) warnings.push(`${pending} \u6761\u8BC4\u8BBA\u7684\u56DE\u590D\u5173\u7CFB\u4ECD\u5F85\u6838\u5BF9\uFF1B\u672A\u731C\u6D4B\u7F3A\u5931\u7684\u76F4\u63A5\u56DE\u590D\u5BF9\u8C61\u3002`);
  if (archive.comments.some((comment) => !itemsByThread.has(comment.threadId))) warnings.push("\u90E8\u5206\u8BC4\u8BBA\u7F3A\u5C11\u5BF9\u5E94\u4F5C\u54C1\uFF0C\u4FDD\u7559\u4E3A\u72EC\u7ACB\u8BB0\u5F55\u3002");
  const data = {
    format: "gonglun-view-3",
    formatVersion: 5,
    exportedAt: exactTime(archive.updatedAt) || exactTime(archive.createdAt),
    scope: { messageId: null, title: `\u77E5\u4E4E\u8D44\u6599${archive.owner?.name ? ` \xB7 ${archive.owner.name}` : ""}` },
    messages,
    relations: projectedRelations,
    users: [...users.values()],
    ...view ? { view } : {},
    zhihu: {
      archiveId: archiveIdentity(archive),
      archive,
      overrides,
      relations: relations2,
      localOperations,
      replyRelations,
      byMessageId,
      inactiveRelationIds: [],
      membershipParents: {},
      warnings,
      readOnly: true
    }
  };
  return projectZhihuLocalAdditions(data, knownDefinitions);
}

// frontend/src/utils/zhihuGonglunExport.ts
function serializeGonglunZhihuViewingData(input) {
  const data = prepareZhihuForViewing(input);
  return `${JSON.stringify({ ...data, exportedAt: (/* @__PURE__ */ new Date()).toISOString() }, null, 2)}
`;
}
export {
  prepareZhihuForViewing,
  serializeGonglunZhihuViewingData as serializeZhihuViewingData
};
