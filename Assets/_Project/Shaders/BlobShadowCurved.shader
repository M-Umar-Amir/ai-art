// Soft contact shadow under the riders and the officer (AAA-feel pass, 18 Dec 2026). A flat quad on the road with an
// analytic radial falloff (no texture), bent by the curved world like the road under it. It works on every graphics
// tier, including Low where real-time shadows are off, so riders never look like they float.
Shader "FoodInc/BlobShadowCurved"
{
    Properties { _BaseColor("Shadow", Color) = (0.02, 0.02, 0.05, 0.6) }
    SubShader
    {
        Tags { "RenderType"="Transparent" "Queue"="Transparent-50" "RenderPipeline"="UniversalPipeline" }
        Pass
        {
            Blend SrcAlpha OneMinusSrcAlpha
            ZWrite Off
            Offset -2, -2
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "ToonCommon.hlsl"
            struct A { float4 vertex : POSITION; float2 uv : TEXCOORD0; };
            struct V { float4 pos : SV_POSITION; float2 uv : TEXCOORD0; };
            V vert(A v) { V o; o.pos = TransformWorldToHClip(CurveWorld(TransformObjectToWorld(v.vertex.xyz))); o.uv = v.uv; return o; }
            half4 frag(V i) : SV_Target
            {
                half r = length(i.uv - 0.5) * 2;           // 0 centre, 1 edge
                half a = smoothstep(1, 0.15, r);           // wide soft core that still reads on dark asphalt
                return half4(_BaseColor.rgb, a * _BaseColor.a);
            }
            ENDHLSL
        }
    }
}
