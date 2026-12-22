import { describe, expect, it } from "vitest";
import { NO_HEX, ShipRegistry } from "./registry";

describe("ShipRegistry", () => {
  it("issues ids in order and resolves them to (hex, slot)", () => {
    const r = new ShipRegistry();
    expect(r.issue(0, 5)).toBe(0);
    expect(r.issue(2, 0)).toBe(1);
    expect([r.hexOf(0), r.slotOf(0)]).toEqual([0, 5]);
    expect([r.hexOf(1), r.slotOf(1)]).toEqual([2, 0]);
  });

  it("keeps an id when the ship moves to another hex", () => {
    const r = new ShipRegistry();
    const id = r.issue(0, 3);
    r.move(id, 4, 17);
    expect([r.hexOf(id), r.slotOf(id)]).toEqual([4, 17]);
  });

  it("never reuses a released id", () => {
    const r = new ShipRegistry();
    const a = r.issue(0, 0);
    r.release(a);
    expect([r.hexOf(a), r.slotOf(a)]).toEqual([NO_HEX, -1]);
    expect(r.issue(0, 0)).toBe(a + 1);
  });

  it("resolves unknown ids to nothing, and rejects changes to them", () => {
    const r = new ShipRegistry();
    expect(r.hexOf(0)).toBe(NO_HEX);
    expect(r.hexOf(-1)).toBe(NO_HEX);
    expect(() => r.move(0, 0, 0)).toThrow();
    expect(() => r.release(3)).toThrow();
  });

  it("grows past its initial capacity", () => {
    const r = new ShipRegistry();
    for (let k = 0; k < 5000; k++) r.issue(k % 7, k);
    expect(r.count).toBe(5000);
    expect([r.hexOf(4999), r.slotOf(4999)]).toEqual([4999 % 7, 4999]);
    expect([r.hexOf(3), r.slotOf(3)]).toEqual([3, 3]);
  });
});
