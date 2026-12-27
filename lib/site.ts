export const SITE = {
  name: "531 Workshop | Custom Furniture & Cutting Boards, Chicagoland",
  /** Short brand name for the title template (`%s — <shortName>`) — using the
   *  full descriptive `name` here would duplicate it, since every page's own
   *  title already reads naturally on its own (e.g. "Small Cutting Board"). */
  shortName: "531 Workshop",
  description:
    "531 Workshop designs and builds custom hardwood furniture and handmade cutting boards across Chicagoland, made by hand and built to last a lifetime.",
  url: process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000",
};
