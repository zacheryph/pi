# Changelog

Changes recorded automatically from Git history, newest first.

## Initial import

Imported from [`get-bb/bb`](https://github.com/get-bb/bb): Run bb threads with Pi.

|           |                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------- |
| Source    | https://github.com/get-bb/bb                                                                                           |
| Directory | `plugins/provider-pi`                                                                                                  |
| Commit    | `a08e116566d1785bc04578a866df8a0359157dd4` (2026-11-18, "Fix stable desktop builds and prepare bb-app 0.50.1 (#7778)") |
| Tree      | `b0b6edcc4ff8c2e27efc27f83e834b99123888f0`, equal to the import commit's                                               |
| Version   | `bb-plugin-provider-pi` 0.1.0                                                                                          |
| License   | see LICENSE; original notice retained in `LICENSE`                                                                     |
| Imported  | 2026-12-02, commit `0352b6a`                                                                                           |

Plain source, not a submodule. bb installs it as a plugin from `bb-personal-pi/`. It
runs beside bb's built-in Pi provider, which ships with bb, under its own provider
and plugin id, `personal-pi`.
