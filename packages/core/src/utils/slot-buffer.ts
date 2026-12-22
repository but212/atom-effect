/**
 * Fixed 4-slot inline buffer with overflow array for index >= 4.
 * Invariant: Fast-lane capacity is structurally fixed to 4 fields (#fastSlot0..#fastSlot3).
 */
export class SlotBuffer<T> {
  /** Physical capacity including null gaps. Tracking this avoids unnecessary array scans. */
  #physicalCapacity = 0;

  /** Actual number of non-null items stored. Used for early-exit in iterations. */
  #activeItemsCount = 0;

  /** Fast-lane slots (separate fields for V8 hidden class optimization) */
  #fastSlot0: T | null = null;
  #fastSlot1: T | null = null;
  #fastSlot2: T | null = null;
  #fastSlot3: T | null = null;

  /** Overflow array for index >= 4 */
  #overflowBuffer: (T | null)[] | null = null;

  /**
   * Internal guard to prevent structural changes during iteration.
   * Logic: If > 0, compact() is deferred.
   */
  #lockCount = 0;
  #hasPendingCompact = false;

  /** Physical capacity (including null gaps). Safe for manual indexed loops. */
  get length(): number {
    return this.#physicalCapacity;
  }

  /** Logical size (number of non-null items). */
  get size(): number {
    return this.#activeItemsCount;
  }

  /** Returns true if the buffer's structure is locked during iteration. */
  get isLocked(): boolean {
    return this.#lockCount > 0;
  }

  /**
   * Retrieves the item at the given index.
   * @returns The item, or null if the slot is empty or out of bounds.
   */
  at(index: number): T | null {
    if (index < 0) return null;
    switch (index) {
      case 0:
        return this.#fastSlot0;
      case 1:
        return this.#fastSlot1;
      case 2:
        return this.#fastSlot2;
      case 3:
        return this.#fastSlot3;
      default: {
        const overflowBuffer = this.#overflowBuffer;
        if (overflowBuffer !== null && index < this.#physicalCapacity) {
          return overflowBuffer[index - 4] ?? null;
        }
        return null;
      }
    }
  }

  /** Return true if the buffer contains the given item. */
  has(item: T): boolean {
    return this.#indexOf(item) !== -1;
  }

  /**
   * Iterates through all non-null items in order.
   */
  forEach(callback: (item: T) => void): void {
    if (this.#activeItemsCount === 0) return;

    this.lock();
    try {
      const s0 = this.#fastSlot0;
      if (s0 !== null) callback(s0);
      const s1 = this.#fastSlot1;
      if (s1 !== null) callback(s1);
      const s2 = this.#fastSlot2;
      if (s2 !== null) callback(s2);
      const s3 = this.#fastSlot3;
      if (s3 !== null) callback(s3);

      for (let i = 0; i < this.#physicalCapacity - 4; i++) {
        const ov = this.#overflowBuffer;
        if (ov === null) break;
        const item = ov[i];
        if (item !== null && item !== undefined) callback(item);
      }
    } finally {
      this.unlock();
    }
  }

  /**
   * Returns true if at least one item satisfies the predicate.
   */
  some(predicate: (item: T) => boolean): boolean {
    if (this.#activeItemsCount === 0) return false;

    this.lock();
    try {
      const s0 = this.#fastSlot0;
      if (s0 !== null && predicate(s0)) return true;
      const s1 = this.#fastSlot1;
      if (s1 !== null && predicate(s1)) return true;
      const s2 = this.#fastSlot2;
      if (s2 !== null && predicate(s2)) return true;
      const s3 = this.#fastSlot3;
      if (s3 !== null && predicate(s3)) return true;

      for (let i = 0; i < this.#physicalCapacity - 4; i++) {
        const ov = this.#overflowBuffer;
        if (ov === null) break;
        const item = ov[i];
        if (item !== null && item !== undefined && predicate(item)) return true;
      }
      return false;
    } finally {
      this.unlock();
    }
  }

  /**
   * Appends an item to the buffer.
   * @returns The index where the item was stored.
   */
  push(item: T): number {
    const nextSlotIndex = this.#physicalCapacity++;
    this.#rawWrite(nextSlotIndex, item);
    this.#activeItemsCount++;
    return nextSlotIndex;
  }

  /**
   * Removes an item by identity.
   * @returns True if the item was found and removed.
   */
  remove(item: T): boolean {
    const idx = this.#indexOf(item);
    if (idx === -1) return false;

    this.#rawWrite(idx, null);
    this.#activeItemsCount--;
    if (this.#lockCount > 0) {
      this.#hasPendingCompact = true;
    } else if (idx === this.#physicalCapacity - 1 && this.#activeItemsCount === idx) {
      this.#physicalCapacity = idx;
      this.#syncOverflowLength(idx);
    } else {
      this.compact();
    }
    return true;
  }

  /**
   * Updates the item at a specific index.
   * Caution: Manual indexing can create gaps. Use compact() if order/density matters.
   */
  setAt(index: number, item: T | null): void {
    if (index < 0) return;
    const previousItem = this.at(index);
    if (previousItem === item) return;

    if (item === null) {
      this.#rawWrite(index, null);
      if (previousItem !== null) {
        this.#activeItemsCount--;
      }
      if (!this.isLocked && index === this.#physicalCapacity - 1) {
        while (this.#physicalCapacity > 0 && this.at(this.#physicalCapacity - 1) === null) {
          this.#physicalCapacity--;
        }
        this.#syncOverflowLength(this.#physicalCapacity);
      }
    } else {
      this.#rawWrite(index, item);
      if (previousItem === null) {
        this.#activeItemsCount++;
      }
      if (index >= this.#physicalCapacity) {
        this.#physicalCapacity = index + 1;
      }
    }
  }

  truncateFrom(index: number): void {
    const targetIndex = Math.max(index, 0);
    const physicalCapacityLimit = this.#physicalCapacity;
    if (targetIndex >= physicalCapacityLimit) return;

    if (targetIndex < 4) {
      const fastLimit = Math.min(physicalCapacityLimit, 4);
      for (let i = targetIndex; i < fastLimit; i++) {
        switch (i) {
          case 0:
            if (this.#fastSlot0 !== null) {
              this.#fastSlot0 = null;
              this.#activeItemsCount--;
            }
            break;
          case 1:
            if (this.#fastSlot1 !== null) {
              this.#fastSlot1 = null;
              this.#activeItemsCount--;
            }
            break;
          case 2:
            if (this.#fastSlot2 !== null) {
              this.#fastSlot2 = null;
              this.#activeItemsCount--;
            }
            break;
          case 3:
            if (this.#fastSlot3 !== null) {
              this.#fastSlot3 = null;
              this.#activeItemsCount--;
            }
            break;
        }
      }
    }

    const ov = this.#overflowBuffer;
    if (ov !== null && physicalCapacityLimit > 4) {
      const ovStart = Math.max(0, targetIndex - 4);
      const ovEnd = physicalCapacityLimit - 4;
      for (let i = ovStart; i < ovEnd; i++) {
        if (ov[i] !== null && ov[i] !== undefined) {
          this.#activeItemsCount--;
        }
      }
    }

    this.#syncOverflowLength(targetIndex);
    this.#physicalCapacity = targetIndex;
  }

  /**
   * Removes all gaps and shifts items toward the front.
   */
  compact(): void {
    if (this.#lockCount > 0) {
      this.#hasPendingCompact = true;
      return;
    }

    const activeItemsCount = this.#activeItemsCount;
    const physicalCapacityCount = this.#physicalCapacity;
    if (activeItemsCount === physicalCapacityCount) return;

    if (activeItemsCount === 0) {
      this.clear();
      return;
    }

    let writeIndex = 0;
    const s0 = this.#fastSlot0;
    const s1 = this.#fastSlot1;
    const s2 = this.#fastSlot2;
    const s3 = this.#fastSlot3;

    if (s0 !== null) writeIndex = 1;
    if (s1 !== null) {
      if (writeIndex === 0) this.#fastSlot0 = s1;
      writeIndex++;
    }
    if (s2 !== null) {
      if (writeIndex === 0) this.#fastSlot0 = s2;
      else if (writeIndex === 1) this.#fastSlot1 = s2;
      writeIndex++;
    }
    if (s3 !== null) {
      if (writeIndex === 0) this.#fastSlot0 = s3;
      else if (writeIndex === 1) this.#fastSlot1 = s3;
      else if (writeIndex === 2) this.#fastSlot2 = s3;
      writeIndex++;
    }

    const ov = this.#overflowBuffer;
    if (physicalCapacityCount > 4 && ov !== null && writeIndex < activeItemsCount) {
      const overflowCount = physicalCapacityCount - 4;
      const limit = Math.min(overflowCount, ov.length);
      for (let i = 0; i < limit; i++) {
        const item = ov[i];
        if (item !== null && item !== undefined) {
          if (writeIndex < 4) {
            if (writeIndex === 0) this.#fastSlot0 = item;
            else if (writeIndex === 1) this.#fastSlot1 = item;
            else if (writeIndex === 2) this.#fastSlot2 = item;
            else this.#fastSlot3 = item;
            ov[i] = null;
          } else {
            const ovWrite = writeIndex - 4;
            if (i !== ovWrite) {
              ov[ovWrite] = item;
              ov[i] = null;
            }
          }
          if (++writeIndex === activeItemsCount) break;
        }
      }
    }

    if (writeIndex <= 1) this.#fastSlot1 = null;
    if (writeIndex <= 2) this.#fastSlot2 = null;
    if (writeIndex <= 3) this.#fastSlot3 = null;

    this.#physicalCapacity = activeItemsCount;
    this.#syncOverflowLength(activeItemsCount);
    this.#hasPendingCompact = false;
  }

  /** Iteration lock. */
  lock(): void {
    this.#lockCount++;
  }

  /** Iteration unlock. */
  unlock(): void {
    if (this.#lockCount <= 0) return;
    if (--this.#lockCount === 0 && this.#hasPendingCompact) {
      this.compact();
    }
  }

  /** Reset the buffer to an empty state. */
  clear(): void {
    this.#fastSlot0 = this.#fastSlot1 = this.#fastSlot2 = this.#fastSlot3 = null;
    this.#physicalCapacity = 0;
    this.#activeItemsCount = 0;
    this.#overflowBuffer = null;
    this.#hasPendingCompact = false;
  }

  #indexOf(item: T): number {
    if (item === null || item === undefined) return -1;
    if (this.#activeItemsCount === 0) return -1;

    if (this.#fastSlot0 === item) return 0;
    if (this.#fastSlot1 === item) return 1;
    if (this.#fastSlot2 === item) return 2;
    if (this.#fastSlot3 === item) return 3;

    const overflowCount = this.#physicalCapacity - 4;
    if (overflowCount <= 0) return -1;

    const overflowBuffer = this.#overflowBuffer;
    if (overflowBuffer !== null) {
      for (let i = 0; i < overflowCount; i++) {
        if (overflowBuffer[i] === item) return i + 4;
      }
    }
    return -1;
  }

  #syncOverflowLength(capacity: number): void {
    const ov = this.#overflowBuffer;
    if (ov === null) return;
    if (capacity <= 4) {
      this.#overflowBuffer = null;
    } else {
      ov.length = capacity - 4;
    }
  }

  #rawWrite(index: number, item: T | null): void {
    switch (index) {
      case 0:
        this.#fastSlot0 = item;
        break;
      case 1:
        this.#fastSlot1 = item;
        break;
      case 2:
        this.#fastSlot2 = item;
        break;
      case 3:
        this.#fastSlot3 = item;
        break;
      default:
        if (this.#overflowBuffer === null) this.#overflowBuffer = [];
        this.#overflowBuffer[index - 4] = item;
        break;
    }
  }
}
