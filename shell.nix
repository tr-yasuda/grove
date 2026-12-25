{ pkgs ? import <nixpkgs> {} }:
pkgs.mkShell {
  packages = with pkgs; [ jdk21 curl nodejs_24 electron git python3 gnumake gcc pkg-config ];
  # Use the NixOS build of Electron instead of the npm-provided Linux binary.
  ELECTRON_OVERRIDE_DIST_PATH = "${pkgs.electron}/bin";
  npm_config_nodedir = "${pkgs.nodejs_24}";
}
