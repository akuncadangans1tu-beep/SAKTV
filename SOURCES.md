# Source rights and provenance register

This register is an operational checklist, not legal advice or a grant of rights. A working HTTP/HLS URL, a public website, a free-to-air label, or an upstream playlist entry does **not** by itself prove permission to redistribute a link or metadata.

## Current review status

| Source | Evidence recorded in repo | Rights status |
| --- | --- | --- |
| DhanyTV (`dhasap/dhanytv`) | Upstream repository and selected playlist path are documented in `README.md`. | Individual channel/stream redistribution terms have not been verified here. |
| iptv-org | Upstream repository and Indonesia playlist path are documented in `README.md`. | Check the upstream repository's current license and the rights for each underlying stream; playlist inclusion is not a blanket grant. |
| Dens.TV community candidates | Community playlist and source page are documented in `README.md` and `sources/dens-tv.m3u`. | Not an official Dens.TV feed; free access and redistribution permission are explicitly unverified. |
| TVRI | Official source page is recorded in `sources/tvri-official.m3u`. | Official origin is known; permission to republish/link each stream still requires review. |
| Angel TV | Public source page is recorded in `sources/angel-tv.m3u`. | Public/FTA availability is not treated as blanket redistribution permission. |

**No entry above is certified as licensed by this repository.** The root repository currently has no code `LICENSE` file either; do not assume permission to reuse the code or playlist. Selecting a code license is a maintainer decision and does not grant rights to the underlying broadcasts.

## Before adding or retaining a source

Record the following in the relevant source file or a linked provenance record:

- Canonical source page and the stream/metadata owner.
- License, written permission, or other documented basis for public linking/redistribution; include evidence and the date checked.
- Geographic, platform, attribution, and expiration conditions.
- Confirmation that the entry does not bypass login, paywall, DRM, or access controls and contains no credentials, session cookies, or temporary tokens.
- Re-review date and a contact/takedown reference if the permission changes.

When authorization is unknown, label it as unverified and do not describe the entry as authorized. Availability checks only confirm a point-in-time network response; they do not establish ownership or permission. Maintainers can temporarily unpublish an entry while a credible rights claim is reviewed.

## Rights/takedown requests

Open an issue at [SAKTV Issues](https://github.com/akuncadangans1tu-beep/SAKTV/issues) with a `[Rights/takedown]` title. Identify the source file and channel/entry, provide the canonical source page (not a temporary stream URL), describe the rights basis for the request, and state the requested action. Maintainers should review the affected entry, pause publication while a credible claim is investigated, and record the outcome in this register; no response-time guarantee is made.

Do **not** post identity documents, private contact details, contracts, cookies, HAR files, tokens, or credential-bearing URLs in a public issue. For sensitive evidence, ask the repository owner through a private contact path listed on their GitHub profile; this repository does not claim to provide a private takedown-reporting system. A platform's own copyright/abuse process may also be used for the hosted content.
