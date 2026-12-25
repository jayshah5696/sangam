# Third-party notices

Sangam renders PDF page images with
[`pypdfium2`](https://github.com/pypdfium2-team/pypdfium2) (BSD-3-Clause or
Apache-2.0), which bundles [PDFium](https://pdfium.googlesource.com/pdfium/) and
its dependencies. The installed package ships their license texts in its
`dist-info/licenses` directory.

Sangam bundles these typefaces from [Fontsource](https://fontsource.org), each
under the SIL Open Font License 1.1. The license text ships in each package's
`LICENSE` file:

- [Inter](https://github.com/rsms/inter)
- [Source Serif 4](https://github.com/adobe-fonts/source-serif)
- [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono)
- [Geist](https://github.com/vercel/geist-font)
- [IBM Plex Sans](https://github.com/IBM/plex)

Sangam uses the following Apache-2.0-licensed packages from Pierre:

- [`@pierre/diffs`](https://www.npmjs.com/package/@pierre/diffs)
- [`@pierre/trees`](https://www.npmjs.com/package/@pierre/trees)

Their license terms are included in the repository's
[Apache License 2.0](./LICENSE) file.

## `@pierre/trees`

This project includes some code derived from
[`@headless-tree/core`](https://github.com/lukasbach/headless-tree).

The initial version of this project used `headless-tree` as the underlying tree
implementation. Pierre has since written its own core at `packages/path-store`,
but many of the best ideas from `headless-tree` made their way to `path-store`
and `trees`. It is hard to identify exactly which code this is at this point,
but definitely things like the drag and drop implementation and the general
list approach to rendering and more. The work that `@lukasbach` has contributed
to this space is greatly appreciated.

Original license for `@headless-tree/core`:

```text
MIT License

Copyright (c) 2023 Lukas Bach

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```
