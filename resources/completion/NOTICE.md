# Completion word lists (cwl)

The `.cwl` files in this folder come from the TeXstudio project
(https://github.com/texstudio-org/texstudio, folder `completion/`, commit 31cc4b7da8e1c66d3ad79585df53c2e4ae7c2601).
They are licensed under the GNU General Public License v3 (see `COPYING.texstudio`).
Because TeXIDE ships them, TeXIDE as a whole is distributed under GPL-3.0-or-later.

TeXIDE parses these files at runtime and adds its own context engine on top
(nested key/value contexts such as `/.style={...}`, `legend style={...}`, user-defined styles).
