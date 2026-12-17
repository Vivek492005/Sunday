/**
 * Monaco shows the rename box (F2) and focuses its input 100 ms later, but the
 * box only turns visible on the editor's next rendered frame. When that frame
 * comes later than 100 ms (a busy or briefly throttled window), the focus call
 * hits a hidden input: the keyboard stays in the code, and the new name gets
 * typed over the symbol instead of into the box.
 *
 * This watches for the box turning visible and gives its input the keyboard
 * then, unless the user has already moved to another part of the window.
 */
export function keepRenameBoxFocused(root: HTMLElement): () => void {
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const box = record.target as HTMLElement;
      if (!box.classList.contains('rename-box') || box.getAttribute('monaco-visible-content-widget') !== 'true') continue;
      const input = box.querySelector<HTMLInputElement>('input.rename-input');
      const active = document.activeElement;
      if (!input || active === input) continue;
      // Take the keyboard from the editor itself (or from nowhere), never from another panel.
      if (active && active !== document.body && !root.contains(active)) continue;
      input.focus();
      // Monaco keeps the range it wants selected (the name, without a file
      // extension and the like) in these attributes.
      const start = input.getAttribute('selectionStart');
      const end = input.getAttribute('selectionEnd');
      if (start !== null && end !== null) input.setSelectionRange(Number(start), Number(end));
      else input.select();
    }
  });
  observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['monaco-visible-content-widget'] });
  return () => observer.disconnect();
}
