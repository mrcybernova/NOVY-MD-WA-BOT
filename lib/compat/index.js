'use strict';
// Novy MD — compat loader (silent: no console spam)
function load(plugins) {
    const adapters = [['core', './core']];
    (async () => {
        for (const [name, file] of adapters) {
            try {
                const list = await require(file).build();
                for (const p of list) { p._source = name; plugins.push(p); }
                // silent — no console.log
            } catch (e) {
                // Only print real failures, not missing vendor folders
                if (!/no such file|Cannot find module.*vendor/i.test(e.message)) {
                    console.error(`[Compat] ${name} failed: ${e.message}`);
                }
            }
        }
        const names = new Set(), prim = new Set();
        for (const p of plugins) { prim.add(p.commands[0]); p.commands.forEach(c => names.add(c)); }
        global.NOVY_STATS = { distinct: prim.size, names: names.size };
    })();
}
module.exports = { load };
