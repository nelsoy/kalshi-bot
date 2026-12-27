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

## Novedades v3
- Barra de estado: TRABAJANDO (verde, con latido), PAUSADO (amarillo) o ERROR / SIN REVISAR (rojo, con el motivo).
- Barra de la ventana de 15 minutos con la fase y cuánto falta para poder entrar.
- Una tarjeta por activo marcado, con lo que está haciendo y su ganancia o pérdida actual.
- Sonido y vibración al comprar, ganar, perder o saltar el stop-loss (se apagan en Ajustes).
- Aviso si la app estuvo fuera de pantalla y el bot dejó de revisar.

## Novedades v4
- El proxy (`proxy-worker.js`) usa `api.elections.kalshi.com` para dinero real, solo reenvía los encabezados de Kalshi y permite DELETE. La app usa la misma dirección.
- Si una orden no se llena completa, la app cancela lo que quedó pendiente. Si no se llenó nada, no registra la posición.
- Después de subir `proxy-worker.js` a GitHub, cópialo también en tu Worker de Cloudflare y pulsa Deploy.

## Novedades v13: materias primas con precio gratis
- Oro, plata, platino, paladio, petróleo WTI, Brent y gas natural toman el precio de **Hyperliquid** (gratis, sin llave ni proxy).
- Kalshi liquida con Pyth, que ya cobra. Por eso el bot ajusta Hyperliquid al nivel de Pyth: el strike de cada ventana es el precio de Pyth al abrir, y el bot escala los precios para que coincidan en ese minuto. Si la diferencia pasa de 5 %, no opera.
- En Simulado, las materias primas se cierran con el resultado oficial de Kalshi.
- Café queda sin precio (Hyperliquid no lo tiene).

## Novedades v15: laboratorio de estrategias
- La nube prueba 27 combinaciones a la vez (minuto de inicio 5/7/9 × ventaja 2/4/6 % × precio máximo 60/75/85¢), con 1 contrato virtual cada una y sin dinero.
- Cada prueba se califica con el resultado oficial de Kalshi. El registro queda guardado en la nube, separado por precios reales (Simulado/Real) y de Demo.
- En Historial → 🧪 Laboratorio: ranking, informe del asesor (acierto vs. lo que necesita para no perder, confianza estadística, activos que pierden) y botón "Aplicar la mejor".
- Nuevo ajuste: "Empieza a comprar en minuto" (5, 7 o 9).
- Tarjetas con barra SÍ/NO, precio contra la meta y gráfica de la ventana en operaciones abiertas.

## Novedades v16: chat con el bot
- Pestaña 💬 Chat: pregúntale por qué compró o no, cómo le fue a una operación, qué dice el laboratorio o qué opina de una propuesta.
- Responde con los datos reales de la nube y del celular, usando la IA gratis de Cloudflare (Workers AI, cuota diaria). No cambia ajustes ni opera.
- En el Worker hace falta el enlace (binding) de Workers AI con el nombre `AI`.

## Novedades v17: meta por hora y freno de cuenta
- Modo meta por hora (Ajustes → Estrategia): tamaño fijo por precio para que el plan de 6 ganadas y 2 perdidas por hora deje la meta ($9/h, mínimo $7/h). Nunca sube el tamaño después de perder y respeta los límites de riesgo.
- Freno de cuenta: si el saldo cae el % elegido (50 % por defecto) desde que se encendió la nube, vende lo abierto y se apaga.
- Resumen cada 15 minutos en el registro de la nube: neto del ciclo, aciertos del día, saldo y la última hora contra la meta.
- Tarjeta ☁️ Nube: barra de la última hora contra la meta.

## Qué NO hace (a diferencia del bot de PC)
- Solo funciona con la app abierta y la pantalla encendida (un celular no deja correr páginas web en segundo plano).
- Algunos activos (HYPE, ZEC, BNB, NEAR) pueden no existir en Coinbase: la app mostrará error solo para ese activo.
- El precio de Coinbase es una aproximación: Kalshi liquida con promedios de CF Benchmarks.
- No usa Bybit, Chainlink ni los 16 señales: usa precio de Coinbase, momentum, RSI y volatilidad.
- Stop-loss opcional (apagado por defecto); no tiene toma de ganancias: si no salta el stop, mantiene hasta el cierre.
- Comisión estimada con la fórmula 0.07·P·(1−P); la real puede variar.

## Riesgos
- Cada operación puede perderse completa. El modelo no está probado con dinero real.
- La llave privada queda guardada en el navegador del celular. Usa una llave sin permiso de retiros.

## Novedades v17: al terminar REAL sigue en Demo
- Cuando la sesión REAL termina (meta del día, pérdida diaria, racha de pérdidas, límite de operaciones, saldo mínimo o freno de cuenta), el bot deja de comprar en real, espera que cierren las posiciones reales y pasa solo a **Demo** (o Simulado si no hay llave demo) para seguir juntando resultados.
- Ajustes → "Al terminar REAL, seguir en" (Demo / Simulado / Nada) y "Meta del día en REAL $" (0 = sin meta).
- Los contadores de operaciones del día y racha de pérdidas ahora son separados por cuenta.
- Solo aplica al bot de la app; el bot de la nube no cambia.

## Novedades v18: toma de ganancia
- Ajustes → "Toma de ganancia" (encendida por defecto) y "% neto" (10 por defecto): vende el contrato antes del cierre cuando la ganancia, ya descontadas las comisiones de compra y venta, llega a ese % de lo invertido.
- Si la venta no se llena, sigue abierta y lo intenta de nuevo en el siguiente ciclo.

## Novedades v19
- Una compra vendida por toma de ganancia ya no cuenta para el límite de compras por ventana: el bot puede volver a entrar en esa misma ventana (respetando la espera entre compras, el minuto de inicio y los demás límites).

## Nube nube-5
- El bot de la nube (worker-bot.js) ahora también tiene: toma de ganancia (% neto), cupo libre en la ventana después de vender con ganancia, contadores separados por cuenta y el paso automático de REAL a Demo/Simulado al terminar la sesión real (incluye el freno de cuenta).
- Para actualizarlo: copia todo worker-bot.js en el editor del Worker de Cloudflare y pulsa Deploy.

## Novedades v20 / nube-8
- **Dos salidas en el laboratorio:** cada prueba mide a la vez mantener hasta el cierre y vender en la toma de ganancia.
- **Confirmación:** "Aplicar la confirmada" solo se activa si la candidata gana también en 100 operaciones nuevas, posteriores a elegirla.
- **Día de Houston:** los límites diarios se reinician a medianoche de Houston, no a las 6 o 7 p. m.
- **Probabilidad guardada:** cada operación guarda lo que dijo el modelo. Si en un rango exagera (30+ casos), el bot la baja; nunca la sube. Se apaga en Ajustes.
