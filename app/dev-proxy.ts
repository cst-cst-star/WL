const DEV_PAGE = "http://127.0.0.1:5173";
export const SERVER = "http://127.0.0.1:4870";

/** The server trusts only its own origin. The proxy may vouch for the development page, never for another website. */
export const trustedOrigin = (origin: string | undefined) => origin === DEV_PAGE ? SERVER : origin;
