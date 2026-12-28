import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { javaSpringRepositorySources } from "../src/modules/java/java.ts";
import {
  collectJpaSources,
  type JpaSource,
} from "../src/modules/java/jpaSources.ts";
import { repositoryProperties } from "../src/modules/java/springRepositoryProperties.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const jdkAvailable = jdkCompilerAvailable();
const repositoryPath = "module/CustomerRepository.java";
const entityPath = "module/Customer.java";
const addressPath = "module/Address.java";
const unusedPath = "module/Unused.java";
const repository = `package shop;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

interface CustomerRepository extends JpaRepository<Customer, Long> {
  Customer findByAddressZipCode(String zipCode);
  Customer findByAddress_ZipCode(String zipCode);
  Customer findById(long id);
  @Query("select c from Customer c") Customer findByAddress(String address);
  Customer findByGarageZipCode(String zipCode);
  Customer findByGarage_ZipCode(String zipCode);
  Customer findByAddressZipCodeContaining(String zipCode);
  Customer findByAddressZipCodeOrGarageZip(String zipCode);
  Customer findByQCode(String code);
  Customer findByURL(String url);
  Customer findByExtraZipCode(String zipCode);
  Customer findByAddressName(String name);
  Customer findByMarked(String marked);
  Customer findByGlobal(String global);
}
`;
const entity = `package shop;
import region.Address;

class Customer {
  Address address;
  String addressZipCode;
  Long id;
  Address garage;
  String garageZip;
  String addressZipCodeContaining;
  String addressZipCodeOrGarageZip;
  String qCode;
  String URL;
  String uRL;
  Address extra;
  public Address getextraZipCode() { return null; }
  @jakarta.persistence.Transient String marked;
  static String global;
}
`;
const address = `package region;

class Address {
  private String zipCode;
}
`;

async function project(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "grove-spring-repository-test-"));
  const sourceRepository = join(root, "repo");
  vi.stubEnv("ADE_WORKTREES", join(root, "trees"));
  const service = new Service(join(root, "sessions.db"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(sourceRepository);
  for (const [path, content] of [
    [repositoryPath, repository],
    [entityPath, entity],
    [addressPath, address],
    [unusedPath, "package shop; class Unused {}\n"],
  ]) {
    const target = join(sourceRepository, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: sourceRepository });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.create(sourceRepository, "Spring Data JPA");
  const search = (source = repository, directory?: string) =>
    service.api.searchJpaRepositoryProperties(session.id, randomUUID(), {
      path: repositoryPath,
      source,
      directory,
    });
  return { session, search, service };
}

it.skipIf(!jdkAvailable)(
  "派生クエリの候補を分解し、Spring Data が優先するプロパティだけを作業ツリーで開く",
  async (context) => {
    const { session, search, service } = await project(context);
    const result = await search();
    expect(result.kind).toBe("repository");
    if (result.kind !== "repository") throw Error(result.kind);
    expect(
      result.methods.map(({ name, properties }) => [
        name,
        properties.map(({ name, path, line }) => [name, path, line]),
      ]),
    ).toEqual([
      ["findByAddressZipCode", [["addressZipCode", entityPath, 6]]],
      [
        "findByAddress_ZipCode",
        [
          ["address", entityPath, 5],
          ["zipCode", addressPath, 4],
        ],
      ],
      [
        "findByGarage_ZipCode",
        [
          ["garage", entityPath, 8],
          ["zipCode", addressPath, 4],
        ],
      ],
      ["findByQCode", [["qCode", entityPath, 12]]],
      ["findByURL", [["URL", entityPath, 13]]],
    ]);
    const { properties } = result.methods[1];
    const open = (snapshot = result.snapshot) =>
      service.api.readWorktreeLocation({
        session: session.id,
        ...properties[1],
        javaSnapshot: snapshot,
      });
    await expect(open()).resolves.toEqual({ content: address });

    await rm(join(session.cwd, unusedPath));
    await expect(open()).resolves.toBeUndefined();
    const afterDeletion = await search();
    expect(afterDeletion.kind).toBe("repository");
    if (afterDeletion.kind !== "repository") throw Error(afterDeletion.kind);
    expect(afterDeletion.methods).toEqual(result.methods);
    await expect(open(afterDeletion.snapshot)).resolves.toEqual({
      content: address,
    });

    // 同名型が増えるとリンク先が同じ内容のままでも元の型を一意に特定できない。
    const duplicate = join(session.cwd, "generated/Customer.java");
    await mkdir(dirname(duplicate));
    await writeFile(duplicate, entity);
    await expect(open(afterDeletion.snapshot)).resolves.toBeUndefined();
    await expect(search()).resolves.toMatchObject({
      kind: "repository",
      methods: [],
    });
    await expect(search(repository, "module")).resolves.toMatchObject({
      kind: "repository",
      methods: expect.arrayContaining([
        expect.objectContaining({ name: "findByAddress_ZipCode" }),
      ]),
    });
  },
  20_000,
);

it.skipIf(!jdkAvailable)(
  "未保存の宣言を使って候補を更新し、解析できない範囲からは移動させない",
  async (context) => {
    const { session, search, service } = await project(context);
    const draft = repository.replace(
      "findByAddressZipCode(String zipCode)",
      "findByGarage(String zipCode)",
    );
    await expect(search(draft)).resolves.toMatchObject({
      kind: "repository",
      methods: expect.arrayContaining([
        {
          name: "findByGarage",
          line: 6,
          properties: [expect.objectContaining({ name: "garage" })],
        },
      ]),
    });
    await expect(service.api.read(session.id, repositoryPath)).resolves.toBe(
      repository,
    );
    await expect(search(`${repository} class {`)).resolves.toEqual({
      kind: "syntax",
    });
    await expect(search(repository, "other")).resolves.toEqual({
      kind: "repositoryOutsideDirectory",
    });
    await expect(search(repository, "module/other")).resolves.toEqual({
      kind: "repositoryOutsideDirectory",
    });
    await expect(search("あ".repeat(180_000))).resolves.toEqual({
      kind: "tooLarge",
    });

    const checkoutAddress = join(session.cwd, addressPath);
    await writeFile(checkoutAddress, "package region; class Address {");
    await expect(search()).resolves.toEqual({ kind: "repositoryIncomplete" });
    await rm(checkoutAddress);
    await symlink(join(session.repo, addressPath), checkoutAddress);
    await expect(search()).resolves.toEqual({ kind: "repositoryIncomplete" });
  },
  20_000,
);

it.skipIf(!jdkAvailable)(
  "名前が同じ別型や継承先を推測せず、作業ツリー上の明示された型とフィールドを使う",
  async () => {
    const definitions = [
      [
        "Repo.java",
        `package shop;
        interface Repo extends org.springframework.data.jpa.repository.JpaRepository<shop.Basic, Long> {
          Basic findByOfficeZipCode(String code);
          Basic findByOfficeZip_Code(String code);
          Basic findByOfficeAddressCountryCode(String code);
          Basic findByOfficeAddress_CountryCode(String code);
          Basic findByOfficeWing_CountryCode(String code);
          Basic findByOffice_Wing_CountryCode(String code);
          Basic findByOffice_WingCountryCode(String code);
          Basic findByOfficeWingCountryCode(String code);
          Basic findByMissing_Unknown(String code);
          Basic findByInherited_Code(String code);
          Basic findByBeanOnlyName(String name);
          Basic findByUnknown(String s);
          Basic findByZipCode();
          Basic findByZipCode(String code) { return null; }
        }
        interface NotSpring extends other.JpaRepository <Basic, Long> { Basic findByOffice(String s); }
        interface NotDirect extends Repo { Basic findByOffice(String s); }
        `,
      ],
      [
        "Basic.java",
        `package shop;
        class Basic {
          Office office;
          Office officeAddress;
          String officeZip;
          String beanOnly;
          String getBeanOnlyName() { return null; }
          java.util.List<Office> missing;
          Derived inherited;
        }
        `,
      ],
      [
        "Office.java",
        `package shop;
        class Office {
          Office wing;
          String zipCode;
          String countryCode;
        }
        class Derived extends Office { String code; }
        `,
      ],
    ] as const;
    const sources: JpaSource[] = definitions.map(([path, content]) => ({
      path,
      fileName: path,
      content,
      version: "version",
    }));
    const units = await javaSpringRepositorySources(sources);
    const parsed = sources.map((file, index) => {
      const unit = units[index];
      if (!unit) throw Error(file.path);
      return { file, unit };
    });
    const results = repositoryProperties(parsed, "Repo.java");
    if (!results) throw Error("解析した候補数が上限を超えました。");
    expect(
      results.map(({ name, properties }) => [
        name,
        properties.map((property) => property.name),
      ]),
    ).toEqual([
      ["findByOfficeAddressCountryCode", ["officeAddress", "countryCode"]],
      ["findByOfficeAddress_CountryCode", ["officeAddress", "countryCode"]],
      ["findByOffice_Wing_CountryCode", ["office", "wing", "countryCode"]],
      ["findByOffice_WingCountryCode", ["office", "wing", "countryCode"]],
      ["findByOfficeWingCountryCode", ["office", "wing", "countryCode"]],
    ]);

    const [origin] = parsed;
    await expect(javaSpringRepositorySources([])).resolves.toEqual([]);
    const overloaded = {
      ...origin,
      unit: {
        ...origin.unit,
        types: origin.unit.types.map((type) => ({
          ...type,
          methods: Array.from(
            { length: 520 },
            (_, position): [string, number] => [
              "findByOfficeAddressCountryCode",
              position + 1,
            ],
          ),
        })),
      },
    };
    expect(
      repositoryProperties([overloaded, ...parsed.slice(1)], "Repo.java"),
    ).toBeUndefined();

    const ambiguousImport = {
      ...origin,
      unit: { ...origin.unit, imports: ["other.org"] },
    };
    expect(
      repositoryProperties([ambiguousImport, ...parsed.slice(1)], "Repo.java"),
    ).toEqual([]);
    const impostor = {
      file: { ...origin.file, path: "JpaRepository.java" },
      unit: {
        ...origin.unit,
        packageName: "org.springframework.data.jpa.repository",
        types: [{ ...origin.unit.types[0], name: "JpaRepository" }],
      },
    };
    expect(repositoryProperties([...parsed, impostor], "Repo.java")).toEqual(
      [],
    );
  },
  15_000,
);

it("Java の候補数の上限に達しても、未ステージの削除済みパスを件数に含めない", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "grove-spring-repository-cap-"));
  context.onTestFinished(async () =>
    rm(root, { recursive: true, force: true }),
  );
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (let index = 0; index < 1_024; index++)
    await writeFile(join(root, `Source${index}.java`), "");
  execFileSync("git", ["add", "."], { cwd: root });
  await rm(join(root, "Source1.java"));
  await writeFile(join(root, "Replacement.java"), "");
  const inspected = await collectJpaSources(
    root,
    { path: "Source0.java" },
    "java",
  );
  expect(inspected).toMatchObject({ kind: "sources", skipped: 0 });
  if (inspected.kind !== "sources") throw Error(inspected.kind);
  expect(inspected.sources).toHaveLength(1_024);
  expect(inspected.sources.map(({ path }) => path)).toContain(
    "Replacement.java",
  );

  await writeFile(join(root, "TooMany.java"), "");
  await expect(
    collectJpaSources(root, { path: "Source0.java" }, "java"),
  ).resolves.toEqual({ kind: "projectTooLarge" });
}, 10_000);

it.skipIf(!jdkAvailable)(
  "同じフィールド宣言の後続名は、その識別子が書かれた行を返す",
  async () => {
    const source = [
      "class Customer {",
      '  String firstName = "lastName", // lastName',
      "    /* field declaration */",
      "    lastName, nickname;",
      "}",
    ]
      .join("\r\n")
      .replace("/* field declaration */\r\n", "/* field declaration */\r");
    const [unit] = await javaSpringRepositorySources([
      { content: source, fileName: "Customer.java" },
    ]);
    expect(unit?.types[0].fields).toEqual([
      ["firstName", "String", 2, true],
      ["lastName", "String", 4, true],
      ["nickname", "String", 4, true],
    ]);
  },
);

it.skipIf(!jdkAvailable)(
  "Unicode エスケープを含む後続名は、位置を推測してリンクにしない",
  async () => {
    const source = String.raw`class Customer {
      String firstName,
        last\u004eame;
    }`;
    const [unit] = await javaSpringRepositorySources([
      { content: source, fileName: "Customer.java" },
    ]);
    expect(unit?.types[0].fields).toEqual([
      ["firstName", "String", 2, true],
      ["lastName", "String", 2, false],
    ]);
  },
);
