const deploymentRepositoryFields = [
  "id",
  "layout",
  "name",
  "releases",
  "snapshots",
  "uniqueVersion",
  "url",
];
const repositoryPolicyFields = ["checksumPolicy", "enabled", "updatePolicy"];

// Maven 3.9 checks prefixed model getters before looking at <properties>.
// A prefix alone is insufficient: build.sourceEncoding is not a Maven model field.
const modelFields = new Map<string, readonly string[]>([
  [
    "",
    [
      "artifactId",
      "build",
      "childProjectUrlInheritAppendPath",
      "ciManagement",
      "contributors",
      "dependencies",
      "dependencyManagement",
      "description",
      "developers",
      "distributionManagement",
      "groupId",
      "id",
      "inceptionYear",
      "issueManagement",
      "licenses",
      "mailingLists",
      "modelEncoding",
      "modelVersion",
      "modules",
      "name",
      "organization",
      "packaging",
      "parent",
      "pluginRepositories",
      "pomFile",
      "prerequisites",
      "profiles",
      "projectDirectory",
      "properties",
      "reporting",
      "reports",
      "repositories",
      "scm",
      "url",
      "version",
    ],
  ],
  [
    "build",
    [
      "defaultGoal",
      "directory",
      "extensions",
      "filters",
      "finalName",
      "outputDirectory",
      "pluginManagement",
      "plugins",
      "pluginsAsMap",
      "resources",
      "scriptSourceDirectory",
      "sourceDirectory",
      "testOutputDirectory",
      "testResources",
      "testSourceDirectory",
    ],
  ],
  ["build.pluginManagement", ["plugins", "pluginsAsMap"]],
  ["ciManagement", ["notifiers", "system", "url"]],
  ["dependencyManagement", ["dependencies"]],
  [
    "distributionManagement",
    [
      "downloadUrl",
      "relocation",
      "repository",
      "site",
      "snapshotRepository",
      "status",
    ],
  ],
  [
    "distributionManagement.relocation",
    ["artifactId", "groupId", "message", "version"],
  ],
  ["distributionManagement.repository", deploymentRepositoryFields],
  ["distributionManagement.repository.releases", repositoryPolicyFields],
  ["distributionManagement.repository.snapshots", repositoryPolicyFields],
  [
    "distributionManagement.site",
    ["childSiteUrlInheritAppendPath", "id", "name", "url"],
  ],
  ["distributionManagement.snapshotRepository", deploymentRepositoryFields],
  [
    "distributionManagement.snapshotRepository.releases",
    repositoryPolicyFields,
  ],
  [
    "distributionManagement.snapshotRepository.snapshots",
    repositoryPolicyFields,
  ],
  ["issueManagement", ["system", "url"]],
  ["organization", ["name", "url"]],
  ["parent", ["artifactId", "groupId", "id", "relativePath", "version"]],
  ["prerequisites", ["maven"]],
  [
    "reporting",
    ["excludeDefaults", "outputDirectory", "plugins", "reportPluginsAsMap"],
  ],
  [
    "scm",
    [
      "childScmConnectionInheritAppendPath",
      "childScmDeveloperConnectionInheritAppendPath",
      "childScmUrlInheritAppendPath",
      "connection",
      "developerConnection",
      "tag",
      "url",
    ],
  ],
]);

const builtInVariables = new Set([
  "basedir",
  "maven.build.timestamp",
  "pom.basedir",
  "pom.baseUri",
  "project.basedir",
  "project.baseUri",
]);

export function mavenModelGetterPath(name: string): string | undefined {
  const fieldPath = /^(?:project|pom)\.(.+)$/.exec(name)?.[1];
  // Plexus title-cases the first character of each getter segment.
  // Dotless i and long s also title-case to ASCII getter initials.
  return fieldPath?.replace(
    /(^|\.)([A-Zıſ])/g,
    (_match, prefix: string, initial: string) =>
      prefix + initial.toUpperCase().toLowerCase(),
  );
}

export function isMavenModelExpression(name: string) {
  if (builtInVariables.has(name)) return true;
  const modelPath = mavenModelGetterPath(name);
  if (!modelPath) return false;
  const separator = modelPath.lastIndexOf(".");
  const owner = separator === -1 ? "" : modelPath.slice(0, separator);
  return (
    modelFields.get(owner)?.includes(modelPath.slice(separator + 1)) ?? false
  );
}
