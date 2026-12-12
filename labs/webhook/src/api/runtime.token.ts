// Kept in its own module so controllers can import the token without importing
// the Nest module factory (which imports the controllers back).
export const WEBHOOK_RUNTIME = 'WEBHOOK_RUNTIME';
