'use strict';

/**
 * Compares two template values strictly, so a layout can mark the current page in the navigation.
 *
 * @param left - First value.
 * @param right - Second value.
 * @returns Whether the two values are identical.
 */
module.exports = (left, right) => left === right;
