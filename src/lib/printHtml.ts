/** Prints a page of its own, so nothing on the screen (pop-ups, scrolling, menus) can cut it off.
 *  Returns a problem instead of printing if something marked data-fit would be cut off. */
export function printHtml(html: string): Promise<string | null> {
  document.getElementById('print-frame')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'print-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  return new Promise((resolve) => {
    frame.onload = () => {
      const w = frame.contentWindow;
      if (!w) return resolve('Printing is not available here');
      const images = [...w.document.images].filter((i) => !i.complete);
      void Promise.all(images.map((i) => new Promise((done) => { i.onload = i.onerror = done; }))).then(() => {
        if ([...w.document.querySelectorAll('[data-fit]')].some((e) => e.scrollHeight > e.clientHeight + 1)) return resolve('The details do not fit on this label size. Choose a taller label.');
        w.focus(); w.print(); // returns once the print window is closed
        // Hand the keyboard back, or the next barcode scan would be typed into this hidden page
        frame.blur(); window.focus();
        resolve(null);
      });
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

export const escapeHtml = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
