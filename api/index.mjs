import { neon } from "@neondatabase/serverless";
import { createSite } from "../hosted/site.mjs";
import { createStore } from "../hosted/store.mjs";

// Dates on the shelf are the reader's, not the server's.
process.env.TZ = "America/Los_Angeles";

let site;
export default {
  fetch(request) {
    if (!site) {
      const sql = neon(process.env.DATABASE_URL);
      site = createSite({
        store: createStore((text, values = []) => sql.query(text, values)),
        origin: "https://www.todd.sh",
        base: "/bookrecs/App",
      });
    }
    return site(request);
  },
};
