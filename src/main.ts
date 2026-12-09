import { definePlugin } from "@clovernt/sdk";

import { initMain } from "./main/index";

export default definePlugin({
    onLoad(ctx) {
        initMain(ctx);
    },
});
