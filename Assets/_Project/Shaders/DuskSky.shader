// Dash Riders dusk sky (PDF cover): indigo zenith, violet band, hot-pink to amber glow on the horizon the
// rider is heading for, faint stars overhead. Procedural, so it costs one full-screen gradient and no texture.
// The maths lives in DuskSkyCommon.hlsl, shared with the street's far fade (ToonCommon.hlsl).
Shader "DashRiders/DuskSky"
{
    Properties
    {
        _Zenith("Zenith", Color) = (0.03, 0.05, 0.16, 1)
        _Band("Upper band", Color) = (0.28, 0.18, 0.42, 1)
        _Horizon("Horizon glow", Color) = (0.98, 0.52, 0.34, 1)
        _Sunset("Sunset core", Color) = (1.0, 0.72, 0.42, 1)
        _Ground("Below horizon", Color) = (0.10, 0.07, 0.14, 1)
        _SunDir("Sunset direction", Vector) = (0.15, 0.08, 1, 0)
        _Exposure("Exposure", Float) = 1.05
    }
    SubShader
    {
        Tags { "Queue" = "Background" "RenderType" = "Background" "PreviewType" = "Skybox" "RenderPipeline" = "UniversalPipeline" }
        Cull Off ZWrite Off
        Pass
        {
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
            CBUFFER_START(UnityPerMaterial)
                half4 _Zenith, _Band, _Horizon, _Sunset, _Ground;
                float4 _SunDir;
                half _Exposure;
            CBUFFER_END
            // Set by TorontoSkyline.cs (26 Nov 2026): the sine of the angle the visible horizon lies below the true
            // horizontal. Ahead in the run the curved world drops the street away, so its end (the road's crest)
            // lies about 7 degrees down; the glow and the far city sit on that crest, under the lowered skyline.
            float _HorizonDip;
            struct A { float4 pos : POSITION; };
            struct V { float4 pos : SV_POSITION; float3 dir : TEXCOORD0; };
            V vert(A i)
            {
                V o;
                o.pos = TransformObjectToHClip(i.pos.xyz);
                o.dir = i.pos.xyz;
                return o;
            }
            #include "DuskSkyCommon.hlsl"
            half4 frag(V i) : SV_Target
            {
                DuskSkyParams s;
                s.zenith = _Zenith.rgb; s.band = _Band.rgb; s.horizon = _Horizon.rgb; s.sunset = _Sunset.rgb; s.ground = _Ground.rgb;
                s.sunDir = _SunDir.xyz; s.exposure = _Exposure; s.dip = _HorizonDip;
                return half4(DuskSkyColour(s, normalize(i.dir), true), 1);
            }
            ENDHLSL
        }
    }
}
