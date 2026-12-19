/**
 * Yes/no questions in Sunday's own dialog, with named buttons
 * ("Move to Recycle Bin" / "Cancel"), as VS Code asks them. The browser's
 * window.confirm only offers OK / Cancel and freezes the page while open, so
 * it is the fallback only when there is no desktop bridge (tests, web build).
 */
export interface ConfirmOptions {
  message: string;
  detail?: string;
  /** The label of the button that goes ahead, e.g. "Move to Recycle Bin". */
  confirm: string;
  cancel?: string;
}

export async function confirmAction(o: ConfirmOptions): Promise<boolean> {
  const ask = window.sunday?.dialog?.ask;
  if (!ask) return window.confirm(o.detail ? `${o.message}\n\n${o.detail}` : o.message);
  const choice = await ask({ message: o.message, detail: o.detail, buttons: [o.confirm, o.cancel ?? 'Cancel'], cancelId: 1 }).catch(() => 1);
  return choice === 0;
}

/** "Recycle Bin" on Windows, "Trash" elsewhere: the name the system uses. */
export function binName(platform: string = navigator.platform): string {
  return /Win/i.test(platform) ? 'Recycle Bin' : 'Trash';
}
