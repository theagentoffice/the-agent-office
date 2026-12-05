import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ensureCrew, type Crew } from './crew.js';

interface FakeArea {
  hidden: boolean;
  child: FakeCanvas;
}

interface FakeCanvas {
  id: string;
  parentElement: FakeArea;
  cloneNode(deep: boolean): FakeCanvas;
  replaceWith(next: FakeCanvas): void;
}

/** A canvas inside its area, just enough DOM for ensureCrew. */
function canvasInArea(): FakeCanvas {
  const area = { hidden: false } as FakeArea;
  const make = (): FakeCanvas => ({
    id: 'signInCrew',
    parentElement: area,
    cloneNode: () => make(),
    replaceWith(next) {
      area.child = next;
    },
  });
  area.child = make();
  return area.child;
}

function fakeCrew(disposed = false): Crew {
  return { disposed, throwPlane() {} };
}

const asCanvas = (c: FakeCanvas): HTMLCanvasElement => c as unknown as HTMLCanvasElement;

describe('ensureCrew', () => {
  it('reuses a crew that is still drawing', () => {
    const canvas = canvasInArea();
    const live = fakeCrew();
    const result = ensureCrew(live, asCanvas(canvas), () => assert.fail('should not mount again'));
    assert.equal(result, live);
    assert.equal(canvas.parentElement.child, canvas);
  });

  it('remounts a disposed crew on a fresh canvas that takes the old one’s place', () => {
    const canvas = canvasInArea();
    const area = canvas.parentElement;
    area.hidden = true;
    const next = fakeCrew();
    let mountedOn: FakeCanvas | null = null;
    const result = ensureCrew(fakeCrew(true), asCanvas(canvas), (c) => {
      mountedOn = c as unknown as FakeCanvas;
      return next;
    });
    assert.equal(result, next);
    assert.notEqual(mountedOn, canvas);
    assert.equal(area.child.id, 'signInCrew');
    assert.equal(area.child, mountedOn);
    assert.equal(area.hidden, false);
  });

  it('mounts the first crew on the canvas it was given', () => {
    const canvas = canvasInArea();
    let mountedOn: FakeCanvas | null = null;
    ensureCrew(null, asCanvas(canvas), (c) => {
      mountedOn = c as unknown as FakeCanvas;
      return fakeCrew();
    });
    assert.equal(mountedOn, canvas);
  });

  it('hides the area when there is no WebGL to mount on', () => {
    const canvas = canvasInArea();
    assert.equal(ensureCrew(null, asCanvas(canvas), () => null), null);
    assert.equal(canvas.parentElement.hidden, true);
  });
});
