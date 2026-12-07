import { describe, expect, it } from 'vitest';
import { isTabNavigationKey, nextTabIndex } from './tab-keyboard.js';

describe('the tab list keyboard', () => {
  it('moves to the next tab with the right arrow', () => {
    expect(nextTabIndex('ArrowRight', 0, 3)).toBe(1);
    expect(nextTabIndex('ArrowRight', 1, 3)).toBe(2);
  });

  it('moves to the previous tab with the left arrow', () => {
    expect(nextTabIndex('ArrowLeft', 2, 3)).toBe(1);
    expect(nextTabIndex('ArrowLeft', 1, 3)).toBe(0);
  });

  it('stops at the ends instead of wrapping around', () => {
    // Wrapping sends a keyboard user back to the tab they just left, which
    // the pattern does not ask for.
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(2);
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(0);
  });

  it('jumps to the first tab with Home', () => {
    expect(nextTabIndex('Home', 2, 3)).toBe(0);
  });

  it('jumps to the last tab with End', () => {
    expect(nextTabIndex('End', 0, 3)).toBe(2);
  });

  it('ignores the other keys', () => {
    expect(nextTabIndex('Enter', 0, 3)).toBeNull();
    expect(nextTabIndex('a', 0, 3)).toBeNull();
    expect(nextTabIndex('ArrowUp', 0, 3)).toBeNull();
  });

  it('has nothing to move to when there are no tabs', () => {
    expect(nextTabIndex('ArrowRight', 0, 0)).toBeNull();
    expect(nextTabIndex('Home', 0, 0)).toBeNull();
  });

  it('recognises the four keys the pattern asks for', () => {
    expect(isTabNavigationKey('ArrowLeft')).toBe(true);
    expect(isTabNavigationKey('ArrowRight')).toBe(true);
    expect(isTabNavigationKey('Home')).toBe(true);
    expect(isTabNavigationKey('End')).toBe(true);
    expect(isTabNavigationKey('Enter')).toBe(false);
    expect(isTabNavigationKey('Tab')).toBe(false);
  });
});
