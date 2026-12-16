# Kalshi Bot 15m (celular)

App web instalable. Opera los contratos de 15 minutos de criptos en Kalshi (BTC, ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC, NEAR) con un modelo simplificado del bot hamad-khawaja/kalshi-trading-bot.

## Instalar en el celular (GitHub Pages, gratis)
1. En github.com crea un repositorio nuevo, por ejemplo `kalshi-bot`.
2. Sube estos archivos: index.html, app.js, core.js, sw.js, manifest.json, icon.svg.
3. Settings > Pages > Source: "Deploy from a branch", rama `main`, carpeta `/ (root)`.
4. Abre `https://TU_USUARIO.github.io/kalshi-bot/` en Chrome del celular.
5. Menú de Chrome (tres puntos) > "Agregar a la pantalla de inicio".

## Primeros pasos (en este orden)
1. Déjala en **Simulado** varios días. No usa dinero ni llaves.
2. Crea cuenta en demo.kalshi.co, genera una llave de demo y pásala a **Demo de Kalshi**.
3. Solo después piensa en **Real**, con límites pequeños.

## Si no carga Kalshi (error de CORS)
Despliega `proxy-worker.js` en Cloudflare Workers (gratis) y pega su dirección en Ajustes > Proxy.

## Novedades v2
- Elige qué activos opera el bot (casillas) y cuál ves en pantalla.
- Ventaja mínima ajustable: 1, 2, 3, 4, 5, 6, 8 o 10 %.
- Stop-loss opcional (Ajustes): sale si el precio de tu lado cae el % que elijas.
- Selector de cuenta arriba: Simulado, Demo Kalshi o Dinero REAL (pide escribir REAL; al reabrir la app vuelve a Simulado).
- Pide a Android que no apague la pantalla mientras el bot está iniciado.

## Commodities (oro, plata, petróleo...)
No incluidos. Kalshi los liquida con precios de Pyth, que ya exige una llave. Cuando tengas una, se pueden añadir.

## Qué NO hace (a diferencia del bot de PC)
- Solo funciona con la app abierta y la pantalla encendida (un celular no deja correr páginas web en segundo plano).
- Algunos activos (HYPE, ZEC, BNB, NEAR) pueden no existir en Coinbase: la app mostrará error solo para ese activo.
- El precio de Coinbase es una aproximación: Kalshi liquida con promedios de CF Benchmarks.
- No usa Bybit, Chainlink ni los 16 señales: usa precio de Coinbase, momentum, RSI y volatilidad.
- No tiene stop-loss ni toma de ganancias: mantiene hasta el cierre.
- Comisión estimada con la fórmula 0.07·P·(1−P); la real puede variar.

## Riesgos
- Cada operación puede perderse completa. El modelo no está probado con dinero real.
- La llave privada queda guardada en el navegador del celular. Usa una llave sin permiso de retiros.
