/** Source CLASSIFY paths only: a REPLY or provenance REFERENCE is not membership. */
export function classificationDescendants(relations, rootId) {
  const byId = relations instanceof Map ? relations : new Map(relations.map(relation => [relation.id, relation]));
  const descendants = new Set(), visited = new Set(), pending = [rootId];
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const relation = byId.get(id);
    if (relation?.relationType !== 'CLASSIFY') continue;
    for (const reference of relation.targetRefs || []) {
      const target = reference.messageId || reference.relationId;
      if (!target) continue;
      descendants.add(target);
      if (byId.get(target)?.relationType === 'CLASSIFY') pending.push(target);
    }
  }
  descendants.delete(rootId);
  return descendants;
}

/** Only the global source-type roots count; folder/author navigation can share originals. */
export function indexGlobalSourceTypes(view) {
  const archive = view.zhihu.archive, relations = new Map(view.relations.map(relation => [relation.id, relation]));
  const counts = new Map(), typeByThread = new Map(), questionByThread = new Map();
  for (const item of archive.items) counts.set(item.id, (counts.get(item.id) || 0) + 1);
  for (const item of archive.items) {
    for (const thread of [`${item.type}:${item.id}`, ...(counts.get(item.id) === 1 ? [item.id] : [])]) {
      typeByThread.set(thread, item.type);
      if (item.type === 'answer' && item.question?.id) questionByThread.set(thread, item.question.id);
    }
  }
  const membersByType = new Map(Object.entries(view.zhihu.byMessageId)
    .filter(([, metadata]) => metadata.kind === 'type-category')
    .map(([id, metadata]) => [metadata.sourceId, classificationDescendants(relations, id)]));
  const originalRecordsHaveOneTypeBranch = Object.entries(view.zhihu.byMessageId).every(([id, metadata]) => {
    if (!['item', 'comment'].includes(metadata.kind)) return true;
    const expected = typeByThread.get(metadata.threadId);
    const containingTypes = [...membersByType].filter(([, members]) => members.has(id)).map(([type]) => type);
    // An orphan comment has no established work type. Do not infer one from its ID.
    return expected ? containingTypes.length === 1 && containingTypes[0] === expected : containingTypes.length === 0;
  });
  return { membersByType, typeByThread, questionByThread, originalRecordsHaveOneTypeBranch };
}
