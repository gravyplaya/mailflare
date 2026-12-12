import * as r0 from "./routes/gatekeeper/route";
import * as r1 from "./routes/gatekeeper/approve/route";

/** Route handlers by the path they answer under /api, picked up by the build's generated app registry. */
const routes = { "gatekeeper": r0, "gatekeeper/approve": r1 };

export default routes;
