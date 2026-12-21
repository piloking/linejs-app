# vendored linejs (browser-standard)

Copy of `packages/linejs/base` and `packages/types` from
[piloking/linejs](https://github.com/piloking/linejs) branch
`browser-standard` at commit `436a4968eb88afee7f139b3eb5e824e35ff7961d` (see VENDOR.json).
Browser-standard linejs: thrift TBinary/TCompact and crypto
(AES/MD5/SHA-1/SHA-256/RSA/X25519) are in-house implementations,
no Buffer / node:* / polyfill dependencies on the base path.

Do not edit by hand. Refresh with:

```sh
git -C ../linejs checkout browser-standard
node scripts/vendor-linejs.mjs
```

License: MIT (see LICENSE).
