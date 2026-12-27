import { isAbsolute } from "node:path";

const approvedConfigFile = process.env.GROVE_STYLELINT_CONFIG_FILE;
if (!approvedConfigFile || !isAbsolute(approvedConfigFile)) {
  throw new Error("The approved Stylelint configuration path is missing.");
}

// Loading a null --config can trigger Stylelint's own search. The approved
// config stays an explicit extension so it cannot select a different config.
export default { extends: [approvedConfigFile] };
