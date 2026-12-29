import { defineRendererPlugin } from "clover:renderer";

import { initRenderer } from "./renderer/index";

export default defineRendererPlugin(ctx => initRenderer(ctx));
