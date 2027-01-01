// Dash Riders: enhanced toon lighting with soft shadows, rim light, fog, and curved-world bend.
// Improved graphics: better light falloff, enhanced rim, ambient occlusion, and color grading.
// Outline pass is drawn only when _OutlineWidth > 0 (characters, rides, pickups).
Shader "FoodInc/ToonCurved"
{
    Properties
    {
        _BaseMap ("Base Map", 2D) = "white" {}
        [Normal] _BumpMap ("Surface normal", 2D) = "bump" {}
        _BumpScale ("Normal strength", Range(0,2)) = 0
        _RoughnessMap ("Measured roughness", 2D) = "white" {}
        _RoughnessStrength ("Measured roughness blend", Range(0,1)) = 0
        _Wetness ("Patchy surface wetness", Range(0,1)) = 0
        _EmissionUsesAlbedo ("Texture-modulated emission", Range(0,1)) = 0
        _WindowInterior ("Window interior detail", Range(0,1)) = 0
        _EmissionMap ("Emission map (lit windows)", 2D) = "black" {}
        _EmissionMapOn ("Use emission map", Range(0,1)) = 0
        _LiveryMap ("Livery logo", 2D) = "clear" {}
        [HideInInspector] _LiveryOn ("Livery", Float) = 0
        [HideInInspector] _LiveryRect ("Livery side rect", Vector) = (0,0,0,0)
        [HideInInspector] _LiveryRear ("Livery rear rect", Vector) = (0,0,0,0)
        [HideInInspector] _LiveryStripe ("Livery stripe", Vector) = (0,0,0,0)
        [HideInInspector] _LiveryColor ("Livery colour", Color) = (1,1,1,1)
        _BaseColor ("Base Color", Color) = (1,1,1,1)
        _WorldTextureScale ("World texture scale", Float) = 0
        _ShadeColor ("Shade Tint", Color) = (0.62,0.66,0.86,1)
        [HDR] _EmissionColor ("Emission", Color) = (0,0,0,0)
        _RimStrength ("Rim", Range(0,1)) = 0.42
        _RimPower ("Rim Power", Range(1,8)) = 4.5
        [HideInInspector] _RiderRim ("Rider silhouette rim", Float) = 0
        [HideInInspector] _RiderRimColor ("Rider rim colour", Color) = (0.45, 0.85, 1, 1)
        _SurfaceStyle ("Physically lit surface", Range(0,1)) = 0
        _Smoothness ("Smoothness", Range(0,1)) = 0.52
        _Metallic ("Metallic", Range(0,1)) = 0.18
        _AmbientStrength ("Ambient Strength", Range(0,1)) = 0.35
        _ShadowSoftness ("Shadow Softness", Range(0,0.5)) = 0.18
        [HideInInspector] _Portrait("Portrait",Float)=0
        [HideInInspector] _GaitPhase("Gait phase",Float)=0
        [HideInInspector] _GaitAmount("Gait amount",Float)=0
        [HideInInspector] _GaitMin("Gait minimum",Float)=0
        [HideInInspector] _GaitHeight("Gait height",Float)=0
        [HideInInspector] _GaitCenter("Gait center",Float)=0
        [HideInInspector] _Outfit("Outfit",Float)=0
        [HideInInspector] _CrewIndex("Crew index",Float)=0
        [HideInInspector] _WardrobeMin("Wardrobe min",Float)=0
        [HideInInspector] _WardrobeHeight("Wardrobe height",Float)=0
        _OutlineWidth ("Outline Width", Range(0,0.05)) = 0
        _OutlineColor ("Outline Color", Color) = (0.12,0.1,0.16,1)
        // Alpha-tested cut-outs (tree leaves): 0 keeps everything. Leaves also render both faces.
        _Cutoff ("Alpha Cutoff", Range(0,1)) = 0
        [Enum(UnityEngine.Rendering.CullMode)] _Cull ("Cull", Float) = 2
        [HideInInspector] _Backdrop ("Skyline backdrop haze", Range(0,1)) = 0
        [HideInInspector] _BackdropFeet ("Skyline haze height", Float) = 0
    }
    SubShader
    {
        Tags { "RenderType"="Opaque" "RenderPipeline"="UniversalPipeline" "Queue"="Geometry" }

        HLSLINCLUDE
        #include "ToonCommon.hlsl"
        ENDHLSL

        Pass
        {
            Name "ForwardToon"
            Tags { "LightMode"="UniversalForward" }
            Cull [_Cull]
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile _ _MAIN_LIGHT_SHADOWS _MAIN_LIGHT_SHADOWS_CASCADE _MAIN_LIGHT_SHADOWS_SCREEN
            #pragma multi_compile_fragment _ _SHADOWS_SOFT
            #pragma multi_compile _ _ADDITIONAL_LIGHTS_VERTEX _ADDITIONAL_LIGHTS
            #pragma multi_compile_fragment _ _REFLECTION_PROBE_BLENDING
            #pragma multi_compile_fragment _ _REFLECTION_PROBE_BOX_PROJECTION
            #pragma multi_compile_fog
            #pragma multi_compile_instancing
            #pragma shader_feature_local _ALPHATEST_ON

            struct Attributes { float4 positionOS : POSITION; float3 normalOS : NORMAL; float2 uv : TEXCOORD0; UNITY_VERTEX_INPUT_INSTANCE_ID };
            struct Varyings
            {
                float4 positionCS : SV_POSITION;
                float2 uv : TEXCOORD0;
                float3 positionWS : TEXCOORD1;
                half3 normalWS : TEXCOORD2;
                half fog : TEXCOORD3;
                float localY : TEXCOORD4;
                float3 positionOS : TEXCOORD5;
                half3 normalOS : TEXCOORD6;
                UNITY_VERTEX_INPUT_INSTANCE_ID
            };

            Varyings vert(Attributes v)
            {
                Varyings o;
                UNITY_SETUP_INSTANCE_ID(v);
                UNITY_TRANSFER_INSTANCE_ID(v, o);
                float3 ws = TransformObjectToWorld(DashPoseOS(v.positionOS.xyz));
                o.positionWS = ws; // unbent position for lighting and shadow lookups
                o.localY = v.positionOS.y;
                o.positionOS = v.positionOS.xyz; o.normalOS = v.normalOS;
                o.positionCS = TransformWorldToHClip(CurveWorld(ws));
                o.normalWS = TransformObjectToWorldNormal(v.normalOS);
                o.uv = TRANSFORM_TEX(v.uv, _BaseMap);
                o.fog = ComputeFogFactor(o.positionCS.z);
                return o;
            }

            half4 frag(Varyings i) : SV_Target
            {
                UNITY_SETUP_INSTANCE_ID(i);
                half3 projectionNormal = abs(i.normalWS);
                float2 worldUV = projectionNormal.y > max(projectionNormal.x, projectionNormal.z) ? i.positionWS.xz :
                    projectionNormal.x > projectionNormal.z ? i.positionWS.zy : i.positionWS.xy;
                float2 surfaceUV = _WorldTextureScale > 0 ? worldUV * _WorldTextureScale : i.uv;
                half4 albedo = SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, surfaceUV) * _BaseColor;
                if (_Outfit > 0.5)
                {
                    float h = (i.localY - _WardrobeMin) / max(_WardrobeHeight, 0.001);
                    // Clothing hues identify the jacket or robot trim while preserving texture detail.
                    bool orange = albedo.r > albedo.g*1.25 && albedo.r > albedo.b*1.4 && albedo.r > 0.22;
                    bool purple = albedo.b > albedo.r*1.15 && albedo.b > albedo.g*1.2 && albedo.b > 0.2;
                    bool gold = albedo.r > 0.3 && albedo.g > 0.25 && albedo.b < albedo.g*0.65;
                    bool jacket = h > 0.44 && h < 0.8;
                    if ((_CrewIndex < 0.5 && orange && jacket) || (_CrewIndex > 0.5 && _CrewIndex < 1.5 && purple && jacket) || (_CrewIndex > 1.5 && gold))
                    {
                        half brightness = max(albedo.r,max(albedo.g,albedo.b));
                        albedo.rgb = brightness * (_CrewIndex > 1.5 ? half3(1,0.12,0.45) : half3(0.06,0.85,1));
                    }
                }
                #ifdef _ALPHATEST_ON
                clip(albedo.a - _Cutoff);
                #endif
                if (_LiveryOn > 0.5)
                {
                    // Fleet wrap in the body's own paint: a brand-colour stripe on the light paint panels of the sides
                    // and rear (never glass, tyres or lamps), and the official logo projected across the side and rear
                    // panels, reading left to right from both sides. Same surface, same lighting: no decal quad.
                    float3 bp = mul(_LiveryObjectToBody, float4(i.positionOS, 1)).xyz;
                    float3 bn = normalize(mul((float3x3)_LiveryObjectToBody, (float3)i.normalOS));
                    half lum = dot(albedo.rgb, half3(0.3, 0.59, 0.11));
                    half sat = max(albedo.r, max(albedo.g, albedo.b)) - min(albedo.r, min(albedo.g, albedo.b));
                    half paint = step(0.42, lum) * step(sat, 0.22);
                    half side = step(0.55, abs(bn.x)), rear = step(0.55, -bn.z);
                    half band = step(_LiveryStripe.x, bp.y) * step(bp.y, _LiveryStripe.y);
                    albedo.rgb = lerp(albedo.rgb, _LiveryColor.rgb, paint * band * saturate(side + rear));
                    float2 uv = float2(-1, -1);
                    if (side > 0.5)
                    {
                        uv = float2((bp.z - _LiveryRect.x) / _LiveryRect.z + 0.5, (bp.y - _LiveryRect.y) / _LiveryRect.w + 0.5);
                        if (bn.x < 0) uv.x = 1 - uv.x;
                    }
                    else if (rear > 0.5 && _LiveryRear.z > 0)
                        uv = float2((bp.x - _LiveryRear.x) / _LiveryRear.z + 0.5, (bp.y - _LiveryRear.y) / _LiveryRear.w + 0.5);
                    if (all(uv >= 0) && all(uv <= 1))
                    {
                        half4 logo = SAMPLE_TEXTURE2D(_LiveryMap, sampler_LiveryMap, uv);
                        albedo.rgb = lerp(albedo.rgb, logo.rgb, logo.a * step(0.25, lum));
                    }
                }
                half3 n = normalize(i.normalWS);
                // Derivative tangent frame works for imported meshes and world-projected paving.
                if (_BumpScale > 0.001)
                {
                    float3 dp1 = ddx(i.positionWS), dp2 = ddy(i.positionWS);
                    float2 duv1 = ddx(surfaceUV), duv2 = ddy(surfaceUV);
                    float3 p2 = cross(dp2, n), p1 = cross(n, dp1);
                    float3 t = p2 * duv1.x + p1 * duv2.x;
                    float3 b = p2 * duv1.y + p1 * duv2.y;
                    float invLength = rsqrt(max(max(dot(t,t), dot(b,b)), 0.000001));
                    half3 detail = UnpackNormalScale(SAMPLE_TEXTURE2D(_BumpMap, sampler_BumpMap, surfaceUV), _BumpScale);
                    n = normalize(t * invLength * detail.x + b * invLength * detail.y + n * detail.z);
                }
                Light main = GetMainLight(TransformWorldToShadowCoord(i.positionWS));
                // Enhanced cel lighting with softer shadow transition
                half ndl = dot(n, main.direction);
                half shadowSoft = 1.0 - _ShadowSoftness;
                half lit = smoothstep(0.0, 0.18, ndl) * lerp(shadowSoft, 1.0, main.shadowAttenuation);
                half3 ambient = SampleSH(n) * _AmbientStrength;
                half3 shade = albedo.rgb * _ShadeColor.rgb * (0.5 + 0.5 * ambient) * half3(0.88, 0.94, 1.12);
                // Improved light calculation with better color response
                half3 light = albedo.rgb * (main.color * 0.72 + ambient * 0.22);
                half3 c = lerp(shade, light, lit);
                // Enhanced ambient occlusion and canyon effect
                half vertical = 1 - abs(n.y);
                half contact = lerp(0.58, 1, smoothstep(0.0, 1.5, i.positionWS.y));
                half canyon = lerp(0.91, 1, saturate(i.positionWS.y / 12.0));
                if (_Portrait > 0.5) { contact = 1; canyon = 1; }
                c *= lerp(1, contact * canyon, vertical);
                // Enhanced rim light with configurable power
                half3 v = normalize(GetWorldSpaceViewDir(i.positionWS));
                half rim = pow(1 - saturate(dot(n, v)), _RimPower) * _RimStrength * (0.35 + 0.65 * lit);
                c += rim * main.color * 0.75;
                // Rider silhouette rim (AAA-feel pass, 18 Dec 2026): a cool edge that does not depend on the key light,
                // so Ace always separates from the dark asphalt and the dusk buildings. Set per rider by DashWardrobe.
                c += _RiderRim * pow(1 - saturate(dot(n, v)), 2.6) * _RiderRimColor.rgb;
                c += _EmissionColor.rgb;
                if (_SurfaceStyle > 0.001)
                {
                    InputData data = (InputData)0;
                    data.positionWS = i.positionWS;
                    data.normalWS = n;
                    data.viewDirectionWS = v;
                    data.shadowCoord = TransformWorldToShadowCoord(i.positionWS);
                    data.bakedGI = SampleSH(n);
                    data.normalizedScreenSpaceUV = GetNormalizedScreenSpaceUV(i.positionCS);
                    data.shadowMask = half4(1,1,1,1);
                    SurfaceData surface = (SurfaceData)0;
                    surface.albedo = albedo.rgb;
                    surface.alpha = albedo.a;
                    surface.metallic = _Metallic;
                    surface.smoothness = _Smoothness;
                    half measuredRoughness = SAMPLE_TEXTURE2D(_RoughnessMap, sampler_RoughnessMap, surfaceUV).r;
                    surface.smoothness = lerp(surface.smoothness, 1-measuredRoughness, _RoughnessStrength);
                    float2 wetUV = i.positionWS.xz;
                    half patch = smoothstep(.12,.78,sin(wetUV.x*.73+sin(wetUV.y*.27))*sin(wetUV.y*.43)*.5+.5) * _Wetness;
                    surface.smoothness = lerp(surface.smoothness,.94,patch);
                    surface.albedo *= lerp(1,.66,patch);
                    surface.normalTS = half3(0,0,1);
                    surface.occlusion = 1;
                    surface.emission = _EmissionColor.rgb * lerp(half3(1,1,1),albedo.rgb,_EmissionUsesAlbedo);
                    // Brand red stays red (1 Jan 2027): backlit, the clipped red channel let the small blue part through
                    // the grade and KFC red read as pink. Only red-dominant texels lose blue; white is untouched.
                    surface.emission.b *= 1 - .75 * _EmissionUsesAlbedo * saturate(1 - 2 * albedo.g / max(albedo.r, 1e-3));
                    if (_EmissionMapOn > .5) surface.emission = _EmissionColor.rgb * SAMPLE_TEXTURE2D(_EmissionMap, sampler_EmissionMap, surfaceUV).rgb;
                    if (_WindowInterior > .5)
                    {
                        // Recess shading, partially closed blinds and a lit ceiling break up flat panes.
                        float2 roomUV = i.uv;
                        half edgeShade = smoothstep(0,.15,min(min(roomUV.x,1-roomUV.x),min(roomUV.y,1-roomUV.y)));
                        half blind = lerp(.48,1,smoothstep(.2,.35,frac(roomUV.y*11)));
                        half depthShade = lerp(.32,1,roomUV.y)*lerp(.4,1,edgeShade);
                        half ceiling = step(.86,roomUV.y)*step(.2,roomUV.x)*step(roomUV.x,.8);
                        surface.emission *= depthShade*blind+ceiling*.3;
                        surface.albedo *= lerp(.25,.8,depthShade);
                    }
                    c = lerp(c, UniversalFragmentPBR(data, surface).rgb * lerp(1, contact * canyon, vertical), _SurfaceStyle);
                }
                if (_Backdrop > 0)
                {
                    // Far skyline: fixed atmospheric haze toward the fog colour, thickest at the feet, where the
                    // distant city fades into the dusk. Lit windows and the tower lights keep part of their glow.
                    half feet = _BackdropFeet > 0 ? 1 - smoothstep(0, _BackdropFeet, i.localY) : 0;
                    half haze = saturate(_Backdrop + (1 - _Backdrop) * 0.35 * feet);
                    c = lerp(c, _BackdropHazeColor.a > 0 ? _BackdropHazeColor.rgb : unity_FogColor.rgb, haze);
                }
                else c = FarSkyFade(MixFog(c, i.fog), i.positionWS);
                return half4(c, 1);
            }
            ENDHLSL
        }

        Pass
        {
            Name "Outline"
            Tags { "LightMode"="SRPDefaultUnlit" }
            Cull Front
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_fog
            #pragma multi_compile_instancing
            struct Attributes { float4 positionOS : POSITION; float3 normalOS : NORMAL; UNITY_VERTEX_INPUT_INSTANCE_ID };
            struct Varyings { float4 positionCS : SV_POSITION; half fog : TEXCOORD0; float3 positionWS : TEXCOORD1; };
            Varyings vert(Attributes v)
            {
                Varyings o;
                UNITY_SETUP_INSTANCE_ID(v);
                float3 ws = TransformObjectToWorld(DashPoseOS(v.positionOS.xyz));
                o.positionWS = ws;
                float3 nws = normalize(TransformObjectToWorldNormal(v.normalOS));
                // Width in world units, scaled by distance a little so far objects keep a readable line.
                float dist = distance(ws, _WorldSpaceCameraPos);
                ws += nws * _OutlineWidth * (1 + dist * 0.04);
                o.positionCS = TransformWorldToHClip(CurveWorld(ws));
                if (_OutlineWidth <= 0) o.positionCS = float4(0, 0, -2, 1); // clipped: no outline
                o.fog = ComputeFogFactor(o.positionCS.z);
                return o;
            }
            half4 frag(Varyings i) : SV_Target
            {
                return half4(FarSkyFade(MixFog(_OutlineColor.rgb, i.fog), i.positionWS), 1);
            }
            ENDHLSL
        }

        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode"="ShadowCaster" }
            ZWrite On ZTest LEqual ColorMask 0
            Cull [_Cull]
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #pragma multi_compile_vertex _ _CASTING_PUNCTUAL_LIGHT_SHADOW
            #pragma shader_feature_local _ALPHATEST_ON
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Shadows.hlsl"
            float3 _LightDirection;
            struct Attributes { float4 positionOS : POSITION; float3 normalOS : NORMAL; float2 uv : TEXCOORD0; UNITY_VERTEX_INPUT_INSTANCE_ID };
            struct ShadowV { float4 positionCS : SV_POSITION; float2 uv : TEXCOORD0; };
            ShadowV vert(Attributes v)
            {
                ShadowV o;
                UNITY_SETUP_INSTANCE_ID(v);
                float3 ws = TransformObjectToWorld(DashPoseOS(v.positionOS.xyz));
                float3 nws = TransformObjectToWorldNormal(v.normalOS);
                float4 cs = TransformWorldToHClip(ApplyShadowBias(ws, nws, _LightDirection));
                #if UNITY_REVERSED_Z
                    cs.z = min(cs.z, UNITY_NEAR_CLIP_VALUE);
                #else
                    cs.z = max(cs.z, UNITY_NEAR_CLIP_VALUE);
                #endif
                o.positionCS = cs;
                o.uv = TRANSFORM_TEX(v.uv, _BaseMap);
                return o;
            }
            half4 frag(ShadowV i) : SV_Target
            {
                // Leaf cut-outs cast leafy shadows, not squares.
                #ifdef _ALPHATEST_ON
                clip(SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, i.uv).a * _BaseColor.a - _Cutoff);
                #endif
                return 0;
            }
            ENDHLSL
        }

        Pass
        {
            Name "DepthOnly"
            Tags { "LightMode"="DepthOnly" }
            ZWrite On ColorMask R
            Cull [_Cull]
            HLSLPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_instancing
            #pragma shader_feature_local _ALPHATEST_ON
            struct Attributes { float4 positionOS : POSITION; float2 uv : TEXCOORD0; UNITY_VERTEX_INPUT_INSTANCE_ID };
            struct DepthV { float4 positionCS : SV_POSITION; float2 uv : TEXCOORD0; };
            DepthV vert(Attributes v)
            {
                UNITY_SETUP_INSTANCE_ID(v);
                DepthV o;
                o.positionCS = TransformWorldToHClip(CurveWorld(TransformObjectToWorld(DashPoseOS(v.positionOS.xyz))));
                o.uv = TRANSFORM_TEX(v.uv, _BaseMap);
                return o;
            }
            half4 frag(DepthV i) : SV_Target
            {
                #ifdef _ALPHATEST_ON
                clip(SAMPLE_TEXTURE2D(_BaseMap, sampler_BaseMap, i.uv).a * _BaseColor.a - _Cutoff);
                #endif
                return 0;
            }
            ENDHLSL
        }
    }
}
