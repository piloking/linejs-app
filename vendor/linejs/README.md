# vendored linejs (browser-standard)

Copy of `packages/linejs/base` and `packages/types` from
[piloking/linejs](https://github.com/piloking/linejs) branch
`browser-standard` at commit `430f8c86e8eb0687cd0ff0a9fa1badd6e33ff950` (see VENDOR.json).
Browser-standard linejs: thrift TBinary/TCompact and crypto
(AES/MD5/SHA-1/SHA-256/RSA/X25519) are in-house implementations,
no Buffer / node:* / polyfill dependencies on the base path.

Do not edit by hand. Refresh with:

```sh
git -C ../linejs checkout browser-standard
node scripts/vendor-linejs.mjs
```

License: MIT (see LICENSE).
