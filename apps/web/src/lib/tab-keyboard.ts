/**
 * The keyboard behaviour of a WAI-ARIA tab list.
 *
 * The pattern asks for four keys: Left and Right move to the previous and next
 * tab, Home moves to the first tab, and End moves to the last. The arrow keys
 * stop at the ends rather than wrapping, because a keyboard user pressing
 * Right on the last tab expects to stay there, not to be sent back to the
 * first.
 *
 * Both tab lists in the app — the coaching panel and the session side panel —
 * use this, so the two behave the same way.
 */

/** The key that a tab list reacts to. */
export type TabKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

/**
 * The tab to move to, or `null` when the key is not one the list reacts to.
 *
 * @param key The key that was pressed.
 * @param currentIndex The index of the tab that has focus.
 * @param tabCount How many tabs the list has.
 */
export function nextTabIndex(key: string, currentIndex: number, tabCount: number): number | null {
  if (tabCount === 0) return null;

  switch (key) {
    case 'ArrowRight':
      return Math.min(currentIndex + 1, tabCount - 1);
    case 'ArrowLeft':
      return Math.max(currentIndex - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return tabCount - 1;
    default:
      return null;
  }
}

/**
 * Whether the key is one a tab list reacts to.
 *
 * A caller uses this to decide whether to call `preventDefault`, so that the
 * page does not scroll sideways when the user presses Right on the last tab.
 */
export function isTabNavigationKey(key: string): key is TabKey {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Home' || key === 'End';
}
