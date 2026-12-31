{ pkgs ? import (builtins.fetchGit {
  url = "https://github.com/NixOS/nixpkgs.git";
  ref = "nixos-unstable";
  rev = "23bf3288d87fd6d46b0f2ef6e7050b770839f5d6";
}) {} }:
pkgs.mkShell {
  packages = with pkgs; [ jdk21 curl nodejs_24 electron git unzip python3 gnumake gcc pkg-config openssl ];
  # Use the NixOS build of Electron instead of the npm-provided Linux binary.
  ELECTRON_OVERRIDE_DIST_PATH = "${pkgs.electron}/bin";
  npm_config_nodedir = "${pkgs.nodejs_24}";
}
