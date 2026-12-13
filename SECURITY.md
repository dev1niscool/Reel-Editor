# Security and privacy

Use artifacts published under [dev1niscool/Reel-Editor releases](https://github.com/dev1niscool/Reel-Editor/releases). Compare their SHA-256 checksums before installing. A digest checks file integrity. It cannot verify the identity of an unsigned publisher. [Installation notes](packaging/README.md) cover platform-specific limitations.

## Report a concern

Please use [private vulnerability reporting](https://github.com/dev1niscool/Reel-Editor/security/advisories/new) if it is available. If private reporting is unavailable, open an issue asking for a confidential contact. Omit the sensitive details from the public issue. Include the app version, platform, affected feature and a minimal example using synthetic data in the private report.

Keep your account folder, logs, project files, transcripts, personal media and active phone transfer links private. The maintainers do not need your password or authentication files.

## Application boundaries

- The editor starts in local mode on a new profile. Review [online actions and storage](docs/privacy.md) before enabling a connection.
- Never use the development test flags to run a released build without browser sandboxing.
- A shared project directory can contain original media, deleted lines, notes and filenames. Share exports and the subtitle files you intend to publish.
- End a phone transfer when it is complete. The local link uses HTTP and anyone with the link and network access can open it until it expires.
- If a downloaded tool fails verification, stop and check the release and source. Downloading a replacement from a third-party mirror can defeat those checks.
