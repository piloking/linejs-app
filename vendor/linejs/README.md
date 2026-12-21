# vendored linejs (browser-standard)

Copy of `packages/linejs/base` and `packages/types` from
[piloking/linejs](https://github.com/piloking/linejs) branch
`browser-standard` at commit `c1a2cd6aa3e6e21f6ad7bf8c5b06af200e941be2` (see VENDOR.json).
Browser-standard linejs: thrift TBinary/TCompact and crypto
(AES/MD5/SHA-1/SHA-256/RSA/X25519) are in-house implementations,
no Buffer / node:* / polyfill dependencies on the base path.

Do not edit by hand. Refresh with:

```sh
git -C ../linejs checkout browser-standard
node scripts/vendor-linejs.mjs
```

License: MIT (see LICENSE).
