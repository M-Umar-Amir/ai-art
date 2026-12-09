#ifndef DASH_DUSK_SKY_COMMON
#define DASH_DUSK_SKY_COMMON

// Dash Riders dusk sky: photographic Toronto-dusk gradient with procedural cloud layers.
// Shared by DuskSky.shader (the skybox) and ToonCommon.hlsl (street far-fade matches the sky exactly).
// `dip` (sine) drops the horizon to the road's crest so the glow sits on the visible street end.

struct DuskSkyParams
{
    half3 zenith, band, horizon, sunset, ground;
    float3 sunDir;
    half exposure;
    float dip;
};

float DuskHash(float3 p) { p = frac(p * 0.3183099 + 0.1); p *= 17.0; return frac(p.x * p.y * p.z * (p.x + p.y + p.z)); }

float DuskNoise(float3 x)
{
    float3 i = floor(x);
    float3 f = frac(x);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = DuskHash(i + float3(0,0,0));
    float n100 = DuskHash(i + float3(1,0,0));
    float n010 = DuskHash(i + float3(0,1,0));
    float n110 = DuskHash(i + float3(1,1,0));
    float n001 = DuskHash(i + float3(0,0,1));
    float n101 = DuskHash(i + float3(1,0,1));
    float n011 = DuskHash(i + float3(0,1,1));
    float n111 = DuskHash(i + float3(1,1,1));
    float nx00 = lerp(n000, n100, f.x);
    float nx10 = lerp(n010, n110, f.x);
    float nx01 = lerp(n001, n101, f.x);
    float nx11 = lerp(n011, n111, f.x);
    float nxy0 = lerp(nx00, nx10, f.y);
    float nxy1 = lerp(nx01, nx11, f.y);
    return lerp(nxy0, nxy1, f.z);
}

float DuskFbm(float3 p)
{
    float v = 0.0;
    float a = 0.55;
    [unroll] for (int i = 0; i < 5; i++)
    {
        v += a * DuskNoise(p);
        p = p * 2.02 + float3(17.1, 9.2, 3.7);
        a *= 0.52;
    }
    return v;
}

// A procedural skyline on the horizon. Kept very subtle: the real 3D TorontoSkyline provides the hero silhouette.
// This only adds faint distant depth when no 3D skyline is present.
half3 DuskSkyline(DuskSkyParams s, float az, float h, half3 c)
{
    half3 haze = lerp(s.horizon, s.band, 0.35);
    [unroll] for (int L = 0; L < 2; L++)
    {
        float scale = L == 0 ? 40.0 : 21.0;
        float x = az * scale + L * 17.31;
        float cell = floor(x), fx = frac(x);
        float r = DuskHash(float3(cell, L, 3.1)), r2 = DuskHash(float3(cell, L, 7.7)), r3 = DuskHash(float3(cell, L, 1.9));
        float width = lerp(0.5, 0.94, r2);
        float half_w = width * 0.5, off = abs(fx - 0.5);
        if (off > half_w) continue;
        float top = (L == 0 ? 0.012 : 0.02) + r * r * (L == 0 ? 0.03 : 0.045);
        float crown = off < half_w * 0.55 && r2 > 0.45 ? top * 0.12 : 0.0;
        float spire = off < 0.02 && r3 > 0.93 ? top * 0.2 : 0.0;
        float H = top + crown + spire;
        if (h > H || h < -0.25) continue;
        half3 body = L == 0 ? lerp(haze, half3(0.16, 0.1, 0.2), 0.35) : half3(0.07, 0.05, 0.11);
        float cols = floor(lerp(5.0, 11.0, r3));
        float u = (fx - (0.5 - half_w)) / width;
        float col = floor(u * cols), row = floor(h * (L == 0 ? 260.0 : 170.0));
        float inCol = step(0.22, frac(u * cols)) * step(frac(u * cols), 0.78);
        float inRow = step(0.3, frac(h * (L == 0 ? 260.0 : 170.0)));
        float lit = step(0.72, DuskHash(float3(cell * 13.0 + col, row, L + 5.0))) * inCol * inRow * step(h, top);
        half3 window = DuskHash(float3(cell, col, row + 9.0)) > 0.3 ? half3(1.0, 0.72, 0.42) : half3(0.78, 0.84, 0.92);
        body += window * lit * (L == 0 ? 0.25 : 0.55);
        if (r > 0.7 && off < 0.03 && abs(h - H) < 0.0015) body = half3(1.0, 0.18, 0.12);
        float feet = saturate(1.0 - h / (L == 0 ? 0.07 : 0.045));
        body = lerp(body, lerp(c, haze, 0.35), saturate(feet * (L == 0 ? 0.55 : 0.3)));
        c = body;
    }
    return c;
}

half3 DuskSkyColour(DuskSkyParams s, float3 d, bool stars)
{
    float h = d.y + s.dip;
    float3 sun = normalize(s.sunDir);
    float3 dir = normalize(float3(d.x, 0.0, d.z));
    float3 sunH = normalize(float3(sun.x, 0.0, sun.z));
    float toward = saturate(dot(dir, sunH));
    float sunDot = saturate(dot(normalize(d), sun));

    // Atmospheric base: deep blue zenith -> plum band -> warm peach horizon.
    float horizonBlend = 1.0 - smoothstep(-0.02, 0.35, h);
    float zenithBlend = smoothstep(0.18, 0.85, h);
    half3 c = lerp(s.band, s.zenith, zenithBlend);
    c = lerp(c, s.horizon, pow(horizonBlend, 1.35));

    // Sunset glow around the sun direction, strongest near the horizon.
    float horizonMask = exp(-abs(h) * 6.0);
    float mie = pow(toward, 8.0);
    float mieWide = pow(toward, 2.2);
    c = lerp(c, s.sunset, saturate(mie * 0.95 * horizonMask + mieWide * 0.18 * horizonMask));
    c += s.sunset * (0.22 * pow(sunDot, 24.0) + 0.06 * pow(sunDot, 4.0)) * saturate(1.0 - zenithBlend);

    // Sun disk (soft).
    float sunDisk = smoothstep(0.9992, 0.99985, sunDot) * smoothstep(-0.02, 0.05, h);
    c += half3(1.0, 0.92, 0.72) * sunDisk * 2.2 * s.exposure;

    // Below the horizon: city haze.
    c = lerp(c, s.ground, smoothstep(-0.01, -0.22, h));

    // Procedural cloud layers (textured look) - only above horizon.
    if (h > -0.02)
    {
        float2 uv = d.xz / max(d.y + 0.35, 0.15);
        float3 p1 = float3(uv * 1.6 + float3(0.4, 0.0, 1.2), 0.0);
        float3 p2 = float3(uv * 3.4 + float3(7.3, 0.0, 2.1), 1.7);
        float n1 = DuskFbm(p1);
        float n2 = DuskFbm(p2);
        float cloud = smoothstep(0.52, 0.78, n1) * 0.75 + smoothstep(0.58, 0.86, n2) * 0.35;
        cloud = saturate(cloud);
        float cloudMask = smoothstep(-0.01, 0.12, h) * (1.0 - smoothstep(0.45, 0.9, h));
        // Clouds: warm-lit near sun/horizon, cooler and darker on the shadowed side.
        half3 cloudLit = lerp(half3(0.72, 0.62, 0.72), s.sunset * 1.15 + half3(0.15, 0.1, 0.08), saturate(mieWide * 0.9 + 0.25));
        half3 cloudDark = lerp(half3(0.28, 0.28, 0.42), s.band * 0.65, 0.5);
        float light = saturate(0.35 + 0.75 * toward * (1.0 - h * 0.8));
        half3 cloudCol = lerp(cloudDark, cloudLit, light);
        c = lerp(c, cloudCol, cloud * cloudMask * 0.55);
        // Thin high wisps.
        float wisp = smoothstep(0.62, 0.82, DuskNoise(float3(uv * 9.0, 3.3))) * smoothstep(0.2, 0.55, h) * (1.0 - smoothstep(0.55, 0.85, h));
        c = lerp(c, lerp(s.band, half3(0.85, 0.75, 0.85), 0.5), wisp * 0.12);
    }

    c = DuskSkyline(s, atan2(d.x, d.z), h, c);
    if (stars)
    {
        float3 cell = floor(d * 260.0);
        float star = step(0.9975, DuskHash(cell));
        float twinkle = 0.7 + 0.3 * DuskHash(cell + 13.7);
        c += star * twinkle * smoothstep(0.28, 0.75, h) * 0.6;
    }

    // Subtle dithering to prevent gradient banding.
    float dither = (DuskHash(d * 913.7) - 0.5) * (1.0 / 255.0) * 2.5;
    c += dither;
    return max(0, c) * s.exposure;
}

#endif
