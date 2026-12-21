/**
 * The shortest password an account may have.
 *
 * One constant for the server rule and the sign-up page. They used to disagree: the page
 * said "at least 8 characters" while the server required 12, so a 9-character password
 * passed the form's own check and was then refused with "Password too short".
 */
export const MIN_PASSWORD_LENGTH = 12;
