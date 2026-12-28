{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  fetchPnpmDeps,
  pnpmConfigHook,
  nodejs_24,
  node-gyp,
  nodejs-slim,
  electron_45,
  makeWrapper,
  makeDesktopItem,
  copyDesktopItems,
  python3,
  git,
}:
let
  manifest = lib.importJSON ./package.json;
  pnpm = stdenv.mkDerivation {
    pname = "pnpm";
    version = manifest.engines.pnpm;
    src = fetchurl {
      url = "https://registry.npmjs.org/@pnpm/exe.linux-x64/-/exe.linux-x64-${manifest.engines.pnpm}.tgz";
      hash = "sha512-WMPwIwsKex7d1yHcJt+cbaDV3cgqG26kVf3+0D4lk0UbjdPwi2OpTh2lj7XaeC9yLvcY4ymwwDaK6P+TLrP5aQ==";
    };
    nativeBuildInputs = [ autoPatchelfHook ];
    buildInputs = [ stdenv.cc.cc.lib ];
    installPhase = "install -Dm755 pnpm $out/bin/pnpm";
    passthru = { inherit nodejs-slim; };
  };
in
assert electron_45.version == manifest.devDependencies.electron;
stdenv.mkDerivation (final: {
  pname = "grove";
  inherit (manifest) version;
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./pnpm-lock.yaml
      ./pnpm-workspace.yaml
      ./tsconfig.json
      ./tsconfig.main.json
      ./vite.config.ts
      ./src
      ./ui
      ./scripts
      ./.github/workflows
      ./LICENSE
    ];
  };
  nativeBuildInputs = [
    nodejs_24
    node-gyp
    pnpm
    pnpmConfigHook
    python3
    makeWrapper
    copyDesktopItems
  ];
  pnpmDeps = fetchPnpmDeps {
    inherit (final) pname version src;
    inherit pnpm;
    fetcherVersion = 5;
    hash = "sha256-7wQlNUqzVXaONBVm8a4mpp79o+8IbAGaxcRZnHvmY6M=";
  };
  buildPhase = ''
    node scripts/supply-chain.ts
    export npm_config_nodedir=${nodejs_24}
    pnpm_config_offline=true pnpm rebuild node-pty
    pnpm run build
    node scripts/stage-linux.ts --app-only
  '';
  desktopItems = [
    (makeDesktopItem {
      name = "grove";
      desktopName = "Grove ADE";
      exec = "grove";
      icon = "applications-development";
      categories = [
        "Development"
        "IDE"
      ];
    })
  ];
  installPhase = ''
    runHook preInstall
    mkdir -p "$out/lib"
    cp -r release/app-only "$out/lib/grove"
    makeWrapper ${electron_45}/bin/electron "$out/bin/grove" \
      --add-flag "$out/lib/grove/resources/app" \
      --suffix PATH : "${lib.makeBinPath [ git python3 ]}"
    runHook postInstall
  '';
  meta.mainProgram = "grove";
})
