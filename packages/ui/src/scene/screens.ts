import * as THREE from 'three';
import { BUG_COLORS, BUG_FRAMES } from '../ui/bugblaster.js';

/** A canvas-backed screen, drawn pixel-chunky like the rest of the room. */
export function pixelScreen(w: number, h: number): { g: CanvasRenderingContext2D | null; tex: THREE.CanvasTexture } {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  return { g: canvas.getContext('2d'), tex };
}

/**
 * Bug Blaster on an 84 by 56 screen: attract mode until somebody is at the
 * controls, then rows of bugs marching at a ship.
 */
export function bugScreen(): { tex: THREE.CanvasTexture; draw: (t: number, playing: boolean) => void } {
  const screen = pixelScreen(84, 56);

  const sprite = (g: CanvasRenderingContext2D, rows: string[], x: number, y: number): void => {
    rows.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) if (row[rx] === '#') g.fillRect(x + rx, y + ry, 1, 1);
    });
  };

  const attract = (g: CanvasRenderingContext2D, frame: number): void => {
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#ff4fa3';
    g.font = '700 20px Fredoka, sans-serif';
    g.fillText('BUG', 42, 22);
    g.fillStyle = '#3ad1ff';
    g.font = '700 12px Fredoka, sans-serif';
    g.fillText('BLASTER', 42, 35);
    g.fillStyle = '#7dff6a';
    sprite(g, BUG_FRAMES[frame % 2] as string[], 10, 10);
    sprite(g, BUG_FRAMES[(frame + 1) % 2] as string[], 66, 10);
    if (frame % 2 === 0) {
      g.fillStyle = '#ffcf4a';
      g.font = '700 8px monospace';
      g.fillText('INSERT COIN', 42, 50);
    }
  };

  const play = (g: CanvasRenderingContext2D, frame: number): void => {
    const sweep = frame % 24;
    const march = sweep < 12 ? sweep : 24 - sweep;
    const drop = Math.floor(frame / 24) % 4;
    for (let row = 0; row < 3; row++) {
      g.fillStyle = BUG_COLORS[row] as string;
      for (let col = 0; col < 5; col++) {
        if ((col * 7 + row * 3 + Math.floor(frame / 6)) % 11 === 0) continue;
        sprite(g, BUG_FRAMES[frame % 2] as string[], 6 + col * 13 + march, 8 + row * 9 + drop * 2);
      }
    }
    const ship = 6 + Math.round(((Math.sin(frame * 0.21) + 1) / 2) * 66);
    g.fillStyle = '#e8e8ff';
    g.fillRect(ship, 49, 9, 3);
    g.fillRect(ship + 3, 47, 3, 2);
    g.fillStyle = '#fff6a0';
    g.fillRect(ship + 4, 44 - ((frame * 5) % 40), 1, 3);
    g.fillStyle = '#ffcf4a';
    g.font = '700 7px monospace';
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillText(String(1200 + (frame % 500) * 10).padStart(5, '0'), 2, 6);
  };

  let drawn = '';
  const draw = (t: number, playing: boolean): void => {
    const g = screen.g;
    const frame = Math.floor(t * (playing ? 8 : 2));
    const key = `${playing}:${frame}`;
    if (!g || key === drawn) return;
    drawn = key;
    g.fillStyle = '#07051a';
    g.fillRect(0, 0, 84, 56);
    if (playing) play(g, frame);
    else attract(g, frame);
    screen.tex.needsUpdate = true;
  };
  return { tex: screen.tex, draw };
}
