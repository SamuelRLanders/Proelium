/**
 * World-level registry of ships by global id. A ship keeps its id for life, even when it moves
 * to another hex and gets a new array slot there; ship programs, squadrons and upgrades attach
 * to this id. Ids count up from 0 and are never reused.
 *
 * An id resolves to (hex, slot) while the ship exists, and to NO_HEX once it is gone (destroyed,
 * or taken back during deployment).
 */

export const NO_HEX = -1;

const INITIAL_CAPACITY = 1024;

export class ShipRegistry {
  /** Number of ids issued so far; the next ship gets this id. */
  count = 0;
  private hexes = new Int32Array(INITIAL_CAPACITY);
  private slots = new Int32Array(INITIAL_CAPACITY);

  /** Issues the next id to a new ship at (hex, slot). */
  issue(hex: number, slot: number): number {
    if (this.count === this.hexes.length) this.grow();
    const id = this.count++;
    this.hexes[id] = hex;
    this.slots[id] = slot;
    return id;
  }

  /** Records a ship's new place: another slot in the same hex, or a slot in another hex. */
  move(id: number, hex: number, slot: number): void {
    this.check(id);
    this.hexes[id] = hex;
    this.slots[id] = slot;
  }

  /** The ship no longer exists. Its id is never issued again. */
  release(id: number): void {
    this.check(id);
    this.hexes[id] = NO_HEX;
    this.slots[id] = -1;
  }

  /** The hex the ship is in, or NO_HEX if it's gone. */
  hexOf(id: number): number {
    return id >= 0 && id < this.count ? this.hexes[id]! : NO_HEX;
  }

  /** The ship's slot in its hex's arrays, or -1 if it's gone. */
  slotOf(id: number): number {
    return id >= 0 && id < this.count ? this.slots[id]! : -1;
  }

  /** Every id's place, for a save: copies cut to `count`. */
  save(): { count: number; hexes: Int32Array; slots: Int32Array } {
    return { count: this.count, hexes: this.hexes.slice(0, this.count), slots: this.slots.slice(0, this.count) };
  }

  /** Puts back what `save` returned. */
  load(s: { count: number; hexes: Int32Array; slots: Int32Array }): void {
    if (s.hexes.length !== s.count || s.slots.length !== s.count) throw new Error("bad saved registry");
    while (this.hexes.length < s.count) this.grow();
    this.count = s.count;
    this.hexes.set(s.hexes);
    this.slots.set(s.slots);
  }

  private check(id: number): void {
    if (id < 0 || id >= this.count) throw new Error(`unknown ship id ${id}`);
  }

  private grow(): void {
    const hexes = new Int32Array(this.hexes.length * 2);
    const slots = new Int32Array(this.slots.length * 2);
    hexes.set(this.hexes);
    slots.set(this.slots);
    this.hexes = hexes;
    this.slots = slots;
  }
}
