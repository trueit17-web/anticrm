// Document Picture-in-Picture: a small window that stays above every program,
// even with the browser minimised. Chromium browsers on computers only.
interface DocumentPip {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

const pip = () => (window as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture;

export const canDetach = () => !!pip();

// An empty window styled like this page. Must be called from a click.
export async function openDetachedWindow(onClose: () => void): Promise<Window> {
  const win = await pip()!.requestWindow({ width: 460, height: 720 });
  for (const node of document.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]')) {
    const copy = node.cloneNode(true) as HTMLElement;
    // A relative address means nothing in the new window.
    if (node instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = node.href;
    win.document.head.appendChild(copy);
  }
  // Theme switches live on <html> and <body>.
  for (const { name, value } of document.documentElement.attributes) win.document.documentElement.setAttribute(name, value);
  win.document.body.className = `${document.body.className} detached-body`.trim();
  win.document.title = "Звонок";
  win.addEventListener("pagehide", onClose, { once: true });
  return win;
}
