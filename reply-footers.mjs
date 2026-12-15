export function setReplyFooters(receipts) {
  if (location.protocol !== 'app:' || location.hostname !== '-'
    || !['/index.html', '/detached-window.html'].includes(location.pathname) || !document.body) return -1;

  const turnFees = new Map(receipts.map(row => [row.turn_id, row]));
  const replyFees = new Map(receipts.map(row => [row.reply_id, row]));
  const badgeAttribute = 'data-codex-relay-fee';
  const finalSelector = '[data-final-response]:not([data-final-response="false"]),[data-local-conversation-final-assistant="true"]';
  const candidateSelector = finalSelector + ',[data-response-update-item]';
  const turnSelector = '[data-turn-key],[data-turn-transcript],[data-chatgpt-conversation-turn]';
  const hiddenSelector = '[hidden],[inert],[aria-hidden="true"]';
  const replyKeys = ['data-response-update-item', 'data-chatgpt-search-message-ids', 'data-content-search-unit-key'];
  const turnKeys = ['data-response-update-turn', 'data-response-annotation-turn', 'data-turn-key'];
  const identityKeys = [...replyKeys, ...turnKeys];
  const identitySelector = identityKeys.map(key => '[' + key + ']').join(',');

  function uniqueReceipt(elements, keys, index) {
    const matches = new Set();
    for (const element of elements) for (const key of keys) {
      const value = element.getAttribute(key);
      if (!value) continue;
      const ids = value.match(/[a-zA-Z0-9_-]+/g) ?? [];
      const uuids = value.match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi) ?? [];
      for (const id of [value, ...ids, ...uuids]) if (index.has(id)) matches.add(index.get(id));
    }
    if (matches.size > 1) return null;
    return matches.values().next().value;
  }

  function draw() {
    const mountedTurns = new Set();
    const mountedBadges = new Set();
    for (const answer of document.querySelectorAll(candidateSelector)) {
      if (answer.closest(hiddenSelector)) continue;
      const turn = answer.closest(turnSelector);
      const identifiers = [answer, ...[...answer.querySelectorAll(identitySelector)].filter(node => !node.closest(hiddenSelector))];
      const byReply = uniqueReceipt(identifiers, replyKeys, replyFees);

      const turnIdentifiers = [...identifiers];
      for (let parent = answer.parentElement; parent; parent = parent.parentElement) {
        if (parent.matches(identitySelector)) turnIdentifiers.push(parent);
      }
      const byTurn = uniqueReceipt(turnIdentifiers, turnKeys, turnFees);
      if (byReply === null || byTurn === null || (byReply && byTurn && byReply !== byTurn)) continue;
      const row = byReply ?? (answer.matches(finalSelector) ? byTurn : undefined);
      if (!row || mountedTurns.has(row.turn_id)) continue;

      const toolbar = answer.querySelector('.turn-action-controls') || [...(turn?.querySelectorAll('.turn-action-controls') ?? [])]
        .find(element => element.closest(turnSelector) === turn && !element.closest(hiddenSelector)
          && (answer.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
      const anchor = toolbar ?? answer;
      const previous = anchor.nextElementSibling;
      const badge = previous?.getAttribute(badgeAttribute) === row.turn_id ? previous : document.createElement('div');
      if (badge !== previous) {
        badge.setAttribute(badgeAttribute, row.turn_id);
        badge.style.cssText = 'margin:4px 0 0;font-size:12px;line-height:1.5;color:var(--text-secondary);color:light-dark(#146479,#81d7e7);font-variant-numeric:tabular-nums;';
        anchor.after(badge);
      }
      const label = row.fee === 'overlap' ? '本轮费用未确认（多轮重叠）'
        : row.fee === 'unavailable' ? '本轮费用未确认'
          : '本轮费用 ' + (row.fee.startsWith('<') ? row.fee : '≈ ' + row.fee);
      if (badge.textContent !== label) badge.textContent = label;
      mountedTurns.add(row.turn_id);
      mountedBadges.add(badge);
    }

    for (const badge of document.querySelectorAll('[' + badgeAttribute + ']')) {
      if (!mountedBadges.has(badge)) badge.remove();
    }
    return mountedBadges.size;
  }

  window.__codexRelayFooter?.disconnect();
  let frame = 0;
  const observer = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
  });
  window.__codexRelayFooter = { disconnect() { observer.disconnect(); if (frame) cancelAnimationFrame(frame); } };
  observer.observe(document.body, { childList: true, subtree: true, attributes: true,
    attributeFilter: [...identityKeys, 'data-final-response', 'data-local-conversation-final-assistant', 'hidden', 'inert', 'aria-hidden'] });
  return draw();
}
