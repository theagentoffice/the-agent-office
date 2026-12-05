/** Dash offset for the progress ring's arc, drawn on a pathLength of 100. */
export function ringOffset(progress: number): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return 100 - clamped * 100;
}

export function progressRing(): { ring: SVGSVGElement; arc: SVGCircleElement } {
  const ns = 'http://www.w3.org/2000/svg';
  const ring = document.createElementNS(ns, 'svg');
  ring.setAttribute('class', 'update-ring');
  ring.setAttribute('viewBox', '0 0 18 18');
  ring.setAttribute('aria-hidden', 'true');
  const circle = (cls: string): SVGCircleElement => {
    const c = document.createElementNS(ns, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '9');
    c.setAttribute('cy', '9');
    c.setAttribute('r', '7.5');
    c.setAttribute('pathLength', '100');
    ring.appendChild(c);
    return c;
  };
  circle('update-ring-track');
  const arc = circle('update-ring-arc');
  arc.style.strokeDashoffset = String(ringOffset(0));
  return { ring, arc };
}
