import { z } from "zod";
import { Service } from "../../src/service.ts";

const [
  database,
  id,
  repository,
  number,
  baseSha,
  headSha,
  account,
  version,
  body,
] = z
  .tuple([
    z.string(),
    z.uuid(),
    z.string(),
    z.coerce.number(),
    z.string(),
    z.string(),
    z.coerce.number(),
    z.uuid(),
    z.string(),
  ])
  .parse(process.argv.slice(2));
const service = new Service(database, () => {});
process.on("disconnect", () => service.store.db.close());
await service.api.githubExecute(
  id,
  repository,
  {
    kind: "review",
    number,
    baseSha,
    headSha,
    event: "COMMENT",
    body,
  },
  account,
  version,
);
process.send?.("reviewReturned");
