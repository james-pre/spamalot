# @spamalot/cli

The `spam` command, for managing packages from many ecosystems alongside git repositories.

`spam` imports package manager backends from the modules in its `backends` setting, and a module provides one by exporting `backend`.
The dnf and Flatpak backends are optional dependencies. When one is not installed, `spam` skips it.
