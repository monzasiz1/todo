// Tastatur-Logik fuer den Notiz-Editor (contentEditable).
//
// Alles laeuft ueber das native `beforeinput`-Event: das feuert auf Desktop
// UND auf der iOS/Android-Bildschirmtastatur zuverlaessig (keydown dort nicht).
//
//  1. Link-Chips sind contenteditable=false. Beginnt/endet eine Markierung
//     IN so einem Chip, verweigert der Browser Loeschen/Ueberschreiben ganz.
//     -> Markierung vorher so erweitern, dass der Chip komplett drin ist.
//  2. Checklisten: Enter erzeugt einen neuen Punkt MIT Kaestchen, Enter auf
//     leerem Punkt beendet die Liste, Ruecktaste am Anfang macht Text daraus.
//  3. Markdown-Kuerzel am Zeilenanfang + Leertaste:
//     "- " / "* " Liste, "1. " Nummerierung, "[] " Checkbox,
//     "# " / "## " / "### " Ueberschrift, "> " Zitat.

const BLOCK_RE = /^(P|DIV|H1|H2|H3|LI|BLOCKQUOTE|PRE)$/;

function selectionIn(root) {
  const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  return { sel, range };
}

function outermostAtom(node, root) {
  let atom = null;
  let n = node;
  while (n && n !== root) {
    if (n.nodeType === 1 && n.getAttribute('contenteditable') === 'false') atom = n;
    n = n.parentNode;
  }
  return atom;
}

function closestEl(node, root, test) {
  let n = node && node.nodeType === 1 ? node : node?.parentNode;
  while (n && n !== root) {
    if (n.nodeType === 1 && test(n)) return n;
    n = n.parentNode;
  }
  return null;
}

function placeCaret(node, atEnd = false) {
  const sel = window.getSelection();
  const r = document.createRange();
  r.selectNodeContents(node);
  r.collapse(!atEnd);
  sel.removeAllRanges();
  sel.addRange(r);
}

function textBeforeCaret(block, range) {
  const r = document.createRange();
  r.selectNodeContents(block);
  r.setEnd(range.startContainer, range.startOffset);
  return r.toString();
}

function makeCheckItem(contentFragment) {
  const item = document.createElement('div');
  item.className = 'ne-check';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  const span = document.createElement('span');
  if (contentFragment) span.appendChild(contentFragment);
  if (!span.textContent) {
    span.textContent = '';
    span.appendChild(document.createElement('br'));
  }
  item.append(cb, document.createTextNode(' '), span);
  return { item, span };
}

// (1) Markierung ueber nicht editierbare Chips ausdehnen.
// Gibt true zurueck, wenn die Auswahl angepasst wurde.
export function expandSelectionOverAtoms(root) {
  const s = selectionIn(root);
  if (!s || s.sel.isCollapsed) return false;
  const startAtom = outermostAtom(s.range.startContainer, root);
  const endAtom = outermostAtom(s.range.endContainer, root);
  if (!startAtom && !endAtom) return false;
  const r = s.range.cloneRange();
  if (startAtom) r.setStartBefore(startAtom);
  if (endAtom) r.setEndAfter(endAtom);
  s.sel.removeAllRanges();
  s.sel.addRange(r);
  return true;
}

// (1b) Rücktaste/Entf direkt neben einem Link-Chip: Chip als Ganzes löschen.
// Chrome macht das meist selbst, iOS-Safari dagegen oft gar nichts.
const isBlank = (n) => n && n.nodeType === 3 && !n.nodeValue.replace(/[\u200B\uFEFF]/g, '');
const isAtom = (n) => n && n.nodeType === 1 && n.getAttribute('contenteditable') === 'false';

function atomBesideCaret(root, backward) {
  const s = selectionIn(root);
  if (!s || !s.sel.isCollapsed) return null;
  const node = s.range.startContainer;
  const offset = s.range.startOffset;
  const inside = outermostAtom(node, root);
  if (inside) return inside;
  if (node.nodeType === 3) {
    const before = node.nodeValue.slice(0, offset).replace(/[\u200B\uFEFF]/g, '');
    const after = node.nodeValue.slice(offset).replace(/[\u200B\uFEFF]/g, '');
    if (backward ? before : after) return null;
    let sib = backward ? node.previousSibling : node.nextSibling;
    while (isBlank(sib)) sib = backward ? sib.previousSibling : sib.nextSibling;
    return isAtom(sib) ? sib : null;
  }
  let sib = backward ? node.childNodes[offset - 1] : node.childNodes[offset];
  while (isBlank(sib)) sib = backward ? sib.previousSibling : sib.nextSibling;
  return isAtom(sib) ? sib : null;
}

export function deleteAtomBesideCaret(root, backward = true) {
  const atom = atomBesideCaret(root, backward);
  if (!atom || !root.contains(atom)) return false;
  const r = document.createRange();
  const parent = atom.parentNode;
  r.setStartBefore(atom);
  r.collapse(true);
  atom.remove();
  // Leere Zeile braucht ein <br>, sonst laesst sie sich nicht mehr anklicken.
  if (parent !== root && !parent.textContent && !parent.querySelector('*')) {
    parent.appendChild(document.createElement('br'));
    r.setStart(parent, 0);
    r.collapse(true);
  }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
  return true;
}

// (2a) Enter in einem Checklisten-Punkt.
export function handleChecklistEnter(root) {
  const s = selectionIn(root);
  if (!s || !s.sel.isCollapsed) return false;
  const item = closestEl(s.range.startContainer, root, (n) => n.classList?.contains('ne-check'));
  if (!item) return false;

  let span = item.querySelector(':scope > span');
  if (!span) {
    span = document.createElement('span');
    item.appendChild(span);
  }

  // Leerer Punkt -> Liste verlassen (wie in Apple Notizen).
  if (!span.textContent.replace(/ /g, ' ').trim()) {
    const p = document.createElement('p');
    p.appendChild(document.createElement('br'));
    item.replaceWith(p);
    placeCaret(p);
    return true;
  }

  // Text hinter dem Caret wandert in den neuen Punkt.
  const tail = document.createRange();
  if (span.contains(s.range.startContainer)) {
    tail.setStart(s.range.startContainer, s.range.startOffset);
  } else {
    // Caret vor dem Text (z. B. neben dem Kaestchen) -> ganzer Text wandert.
    tail.setStart(span, 0);
  }
  tail.setEnd(span, span.childNodes.length);
  const frag = tail.extractContents();
  if (!span.textContent) span.appendChild(document.createElement('br'));

  const { item: next, span: nextSpan } = makeCheckItem(frag);
  item.after(next);
  placeCaret(nextSpan);
  return true;
}

// (2b) Ruecktaste ganz am Anfang eines Checklisten-Punkts -> normaler Text.
export function handleChecklistBackspace(root) {
  const s = selectionIn(root);
  if (!s || !s.sel.isCollapsed) return false;
  const item = closestEl(s.range.startContainer, root, (n) => n.classList?.contains('ne-check'));
  if (!item) return false;
  const span = item.querySelector(':scope > span');
  if (span && span.contains(s.range.startContainer) && textBeforeCaret(span, s.range) !== '') return false;
  const p = document.createElement('p');
  if (span) while (span.firstChild) p.appendChild(span.firstChild);
  if (!p.textContent) {
    p.textContent = '';
    p.appendChild(document.createElement('br'));
  }
  item.replaceWith(p);
  placeCaret(p);
  return true;
}

// (3) Markdown-Kuerzel beim Tippen der Leertaste.
export function applyMarkdownShortcut(root) {
  const s = selectionIn(root);
  if (!s || !s.sel.isCollapsed) return false;
  // Schneller Ausstieg: Kuerzel sind max. 3 Zeichen lang. Steht der Caret
  // weiter hinten in seinem Textknoten, kann es keins sein — so muss bei
  // langen Notizen nicht bei jedem Leerzeichen der Text davor gebaut werden.
  if (s.range.startContainer.nodeType === 3 && s.range.startOffset > 3) return false;
  const block = closestEl(s.range.startContainer, root, (n) => BLOCK_RE.test(n.tagName));
  // Nur in normalen Absaetzen (oder direkt im Editor), nicht in Listen/Checks.
  if (block && !/^(P|DIV)$/.test(block.tagName)) return false;
  if (block && block.classList?.contains('ne-check')) return false;
  if (block && closestEl(block, root, (n) => /^(LI|BLOCKQUOTE|PRE|TABLE)$/.test(n.tagName))) return false;

  const container = block || root;
  const prefix = textBeforeCaret(container, s.range).replace(/ /g, ' ');
  if (!/^(-|\*|1\.|\[\s?\]|#{1,3}|>)$/.test(prefix)) return false;

  // Kuerzel entfernen
  const del = document.createRange();
  del.selectNodeContents(container);
  del.setEnd(s.range.startContainer, s.range.startOffset);
  del.deleteContents();
  // Leerer Absatz braucht ein <br> + Caret, sonst formatiert der Browser nichts.
  if (!container.textContent && container !== root && !container.querySelector('br')) {
    container.appendChild(document.createElement('br'));
  }
  if (container !== root) placeCaret(container);

  const exec = (cmd, val = null) => document.execCommand(cmd, false, val);
  if (prefix === '-' || prefix === '*' || prefix === '1.') {
    // Liste selbst bauen: execCommand wuerde sie IN das <p> schachteln.
    const list = document.createElement(prefix === '1.' ? 'ol' : 'ul');
    const li = document.createElement('li');
    const restRange = document.createRange();
    restRange.selectNodeContents(container);
    li.appendChild(restRange.extractContents());
    if (!li.textContent) { li.textContent = ''; li.appendChild(document.createElement('br')); }
    list.appendChild(li);
    if (container === root) root.appendChild(list); else container.replaceWith(list);
    placeCaret(li);
    return true;
  }
  if (prefix.startsWith('#')) return exec('formatBlock', `<h${prefix.length}>`) || true;
  if (prefix === '>') return exec('formatBlock', '<blockquote>') || true;

  // Checkbox: restlichen Absatzinhalt in einen Checklisten-Punkt packen
  const rest = document.createRange();
  rest.selectNodeContents(container);
  const frag = rest.extractContents();
  const { item, span } = makeCheckItem(frag);
  if (block) {
    block.replaceWith(item);
  } else {
    root.appendChild(item);
  }
  placeCaret(span);
  return true;
}

// (4) iOS-Safari: Text, der direkt im Editor (ohne Absatz) steht, bringt
// WebKit bei laengeren Zeilen dazu, die ganze Seite einzufrieren. Text, der
// vom Server kommt, steckt immer in <p> -> damit laeuft es. Deshalb Text
// immer in einem Absatz halten.
const INLINE_ROOT_RE = /^(#text|A|B|STRONG|I|EM|U|S|DEL|STRIKE|CODE|SPAN|BR|MARK|SUB|SUP|SMALL)$/;

function isRootEmpty(root) {
  for (const n of root.childNodes) {
    if (n.nodeType === 3 && n.nodeValue.replace(/[\s\u200B\uFEFF]/g, '')) return false;
    if (n.nodeType === 1 && n.nodeName !== 'BR') return false;
  }
  return true;
}

// Erste Eingabe in einen leeren Editor: selbst in ein <p> schreiben.
export function insertIntoEmptyEditor(root, text) {
  if (!isRootEmpty(root)) return false;
  const p = document.createElement('p');
  const t = document.createTextNode(text);
  p.appendChild(t);
  root.replaceChildren(p);
  const sel = window.getSelection();
  const r = document.createRange();
  r.setStart(t, t.length);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  return true;
}

// Lose Inline-Inhalte direkt im Editor in <p> packen; Caret bleibt erhalten.
export function wrapRootInline(root) {
  let hasLoose = false;
  for (const n of root.childNodes) {
    if (n.nodeType === 3 ? n.nodeValue.replace(/[\s\u200B\uFEFF]/g, '') : (n.nodeType === 1 && n.nodeName !== 'BR' && INLINE_ROOT_RE.test(n.nodeName))) { hasLoose = true; break; }
  }
  if (!hasLoose) return false;
  const sel = window.getSelection();
  const saved = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  const keep = saved && root.contains(saved.startContainer) && saved.startContainer !== root
    ? { node: saved.startContainer, offset: saved.startOffset } : null;
  let p = null;
  for (const n of Array.from(root.childNodes)) {
    const inline = n.nodeType === 3 || (n.nodeType === 1 && INLINE_ROOT_RE.test(n.nodeName));
    if (!inline) { p = null; continue; }
    if (n.nodeName === 'BR' && p) { n.remove(); p = null; continue; }
    if (!p) { p = document.createElement('p'); root.insertBefore(p, n); }
    p.appendChild(n);
  }
  root.querySelectorAll(':scope > p').forEach((el) => {
    if (!el.childNodes.length) el.appendChild(document.createElement('br'));
  });
  if (keep && keep.node.isConnected) {
    const r = document.createRange();
    r.setStart(keep.node, Math.min(keep.offset, keep.node.nodeType === 3 ? keep.node.length : keep.node.childNodes.length));
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  return true;
}

// Bindet alles an den Editor. onChange wird nach jeder eigenen DOM-Aenderung
// aufgerufen (State-Sync/Speichern). Gibt eine Aufraeumfunktion zurueck.
export function attachEditorKeys(root, { onChange, isComposing, isReadOnly } = {}) {
  const onBeforeInput = (e) => {
    if (isReadOnly?.()) return;
    if (e.isComposing || isComposing?.()) return;
    const type = e.inputType || '';

    // (4) Erste Eingabe / lose Texte immer in einen Absatz.
    if ((type === 'insertText' || type === 'insertReplacementText') && e.data && root.contains(window.getSelection()?.anchorNode || null)
      && insertIntoEmptyEditor(root, e.data)) {
      e.preventDefault();
      onChange?.();
      return;
    }
    if (type.startsWith('insert')) wrapRootInline(root);

    // (1) Auswahl mit Chips am Rand: selbst ausfuehren, sonst passiert nichts.
    if ((type.startsWith('delete') || type === 'insertText' || type === 'insertReplacementText'
      || type === 'insertParagraph' || type === 'insertLineBreak' || type === 'insertFromPaste')
      && expandSelectionOverAtoms(root)) {
      e.preventDefault();
      document.execCommand('delete');
      if (type === 'insertParagraph') document.execCommand('insertParagraph');
      else if (type === 'insertLineBreak') document.execCommand('insertLineBreak');
      else if (type === 'insertFromPaste') {
        const txt = e.dataTransfer?.getData?.('text/plain');
        if (txt) document.execCommand('insertText', false, txt);
      } else if (type === 'insertText' || type === 'insertReplacementText') {
        const txt = e.data ?? e.dataTransfer?.getData?.('text/plain') ?? '';
        if (txt) document.execCommand('insertText', false, txt);
      }
      onChange?.();
      return;
    }

    let handled = false;
    if (type === 'insertParagraph') handled = handleChecklistEnter(root);
    else if (type === 'deleteContentBackward') {
      handled = deleteAtomBesideCaret(root, true) || handleChecklistBackspace(root);
    } else if (type === 'deleteContentForward') handled = deleteAtomBesideCaret(root, false);
    else if (type === 'insertText' && e.data === ' ') handled = applyMarkdownShortcut(root);
    if (handled) {
      e.preventDefault();
      onChange?.();
    }
  };

  // Ausschneiden: Chips am Rand ebenfalls komplett mitnehmen.
  const onCut = () => { expandSelectionOverAtoms(root); };

  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* egal */ }
  // Bestehende Notizen mit losem Text beim Oeffnen einmal reparieren.
  wrapRootInline(root);
  root.addEventListener('beforeinput', onBeforeInput);
  root.addEventListener('cut', onCut);
  return () => {
    root.removeEventListener('beforeinput', onBeforeInput);
    root.removeEventListener('cut', onCut);
  };
}
