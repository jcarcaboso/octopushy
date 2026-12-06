/** Puts `text` on the clipboard, with a fallback for plain HTTP; `button` is the control pressed, focused again after. */
export async function copyText(text: string, button: HTMLElement): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back below.
  }
  // Plain HTTP on a LAN address has no clipboard API. An open modal dialog makes the rest of the page inert, and an
  // inert textarea copies nothing, so the textarea goes into the button's dialog when there is one.
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  (button.closest("dialog") ?? document.body).appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    button.focus();
  }
}
