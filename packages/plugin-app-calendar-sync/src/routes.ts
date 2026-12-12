import * as r0 from "./routes/calendar-sync/route";
import * as r1 from "./routes/calendar-sync/[id]/route";
import * as r2 from "./routes/calendar-sync/connect/route";
import * as r3 from "./routes/calendar-sync/scan/route";
import * as r4 from "./routes/calendar-sync/sync/route";

/** Route handlers by the path they answer under /api, picked up by the build's generated app registry. */
export default {
	"calendar-sync": r0,
	"calendar-sync/[id]": r1,
	"calendar-sync/connect": r2,
	"calendar-sync/scan": r3,
	"calendar-sync/sync": r4,
};
