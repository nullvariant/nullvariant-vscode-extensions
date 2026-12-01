/**
 * The command line output of the scripts. Every script prints through these two
 * functions, so that the one place that writes to the console is here.
 */

/**
 * Prints a line of the normal output of a script.
 * @param {string} message
 * @returns {void}
 */
export function printLine(message) {
  // eslint-disable-next-line no-console -- the scripts are command line tools: what they print is what they are for, and this is the one place that prints it
  console.log(message);
}

/**
 * Prints a line of the error output of a script.
 * @param {string} message
 * @returns {void}
 */
export function printErrorLine(message) {
  console.error(message);
}
