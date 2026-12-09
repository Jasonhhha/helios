// Shared by the visible volume and by refracted rays crossing the chamber.
// Coordinates are in scene units, relative to the suspended figure's origin.
// RGB is local source radiance, alpha is extinction per scene unit.
export const spiritMedium = /* glsl */ `
  uniform float uClock, uSurge, uFailure, uPurity, uPulse;

  float spBell(float x) { return exp(-min(x*x, 45.0)); }

  float spHaze(float r) {
    float t = clamp(1.0 - r*r, 0.0, 1.0);
    return t*t*(2.0-t);
  }

  // A draped sleeve is a folded, twisted volume with an open space below the
  // upper arm. Its long lower edge grows thinner than the luminous shoulder.
  float spSleeve(vec3 p, float side, float breath) {
    float lengthY = (side < 0.0 ? 0.41 : 0.37)-0.063*uSurge;
    float t = (0.151+0.023*uSurge-p.y)/lengthY;
    if (t <= 0.0 || t >= 1.0) return 0.0;
    float weight = smoothstep(0.0,0.09,t)*(1.0-smoothstep(0.84,1.0,t));
    float arch = sin(3.14159*t);
    float open = 0.066*uSurge - 0.024*uPurity;
    float outer = (0.109 + 0.077*arch + open*arch + 0.004*breath)*(1.0-0.28*t);
    vec2 center = vec2(0.024 + side*outer - 0.095*t*t, -0.026 + 0.044*t-0.058*uSurge*arch);
    center.x += 0.013*t*sin(6.2*t-0.45*uClock+side);
    center.y += 0.024*arch*side + 0.011*t*cos(5.3*t-0.32*uClock);
    vec2 across = p.xz-center;
    float turn = side*(0.14+1.18*t);
    vec2 dir = vec2(cos(turn),sin(turn));
    float u = dot(across,dir)/(0.048*(1.0-0.65*t)+0.012*arch);
    float v = dot(across,vec2(-dir.y,dir.x))/(0.034*(1.0-0.72*t)+0.008);
    v -= 0.43*sin(2.6*u + 4.9*t + side);
    float width = u*u + v*v;
    float mist = spHaze(sqrt(width));
    float seam = spBell((u-0.22*sin(4.9*t+side))*4.4)*spBell(v*1.5);
    float edge = spBell((u+0.56-0.12*sin(8.0*t+side))*7.4)*spBell(v*1.3);
    return weight*(3.8*mist + (9.5*seam+14.0*edge)*(1.0-smoothstep(0.65,1.05,width)));
  }

  vec4 spiritMedium(vec3 p) {
    if (p.y < -0.393 || p.y > 0.375 || abs(p.x)>0.265 || abs(p.z)>0.176) return vec4(0.);
    float breath = 0.5 + 0.5*sin(1.0833078*uClock-0.7);
    float inclination = 0.038*sin(0.54*uClock-0.8) + 0.038*uSurge;

    // A subtly inclined brow, narrowing jaw and an exposed column of neck
    // establish the likeness without eyes, a mouth or an opaque face mesh.
    vec3 h = p - vec3(0.041,0.267+0.004*breath,0.020);
    h.x += (0.14+inclination)*h.y;
    h.z -= 0.11*h.y;
    float jaw = smoothstep(-0.090,0.018,h.y);
    vec3 cranial = h/vec3(0.053+0.021*jaw,0.092,0.048+0.018*jaw);
    float skull = length(cranial);
    float face = 6.6*spHaze(skull) + 9.7*spBell((skull-0.77)*8.7)*(1.0-smoothstep(0.94,1.08,skull));
    float neck = 10.0*spHaze(length((p-vec3(0.034,0.175,0.003))/vec3(0.043,0.051,0.042)));

    // Light catches the thin cowl behind the head. Its open front keeps the
    // crown and the neck clear from every oblique viewing angle.
    float hairT = clamp((0.34-p.y)/0.265,0.0,1.0);
    vec3 veil = p-vec3(0.034-0.047*hairT*hairT,0.238,-0.025-0.025*hairT);
    veil.x += 0.16*veil.y;
    float flow = sin(7.0*hairT-0.47*uClock);
    veil.x -= (0.003+0.017*uSurge)*hairT*flow;
    float hoodR = length(veil/vec3(0.082+0.018*hairT,0.122,0.067));
    float back = 1.0-smoothstep(-0.014,0.055,p.z);
    float hood = (3.1*spBell((hoodR-0.79)*5.4)+17.0*spBell((hoodR-0.89)*13.5))*back;
    hood *= 0.67+0.33*sin(84.0*veil.x-39.0*veil.z+1.7*flow);

    float y = p.y + 0.11*(p.x-0.02);
    float t = clamp((0.138-y)/0.52,0.0,1.0);
    float tail = t*t;
    vec2 spine = vec2(0.025-0.173*tail+0.023*sin(4.8*t), -0.002+0.031*sin(4.2*t));
    spine.x += 0.013*tail*sin(7.3*t-0.44*uClock);
    spine.y += 0.012*tail*cos(6.1*t-0.37*uClock);
    float gather = 1.0-smoothstep(0.46,1.0,t);
    float width = (0.091+0.030*spBell((y-0.069)*17.0)+0.022*sin(3.14159*t))*(0.09+0.91*gather);
    width *= 1.0+0.032*breath+0.10*uSurge*(1.0-uPurity);
    float depth = width*(0.65+0.08*sin(3.4*t));
    vec2 body = (p.xz-spine)/vec2(width,depth);
    float phi = atan(body.y+0.00001,body.x+0.00001);
    float rib = 0.73 + 0.15*cos(4.0*phi+3.5*t) + 0.083*cos(7.0*phi-5.7*t+0.25*flow);
    float r = length(body);
    float skirtEnds = (1.0-smoothstep(0.10,0.165,y))*smoothstep(-0.392,-0.335,y);
    float fold = spBell((r-rib)*7.5);
    float threadPhase = 12.2*body.x+5.0*t+0.69*sin(2.6*t-0.32*uClock);
    float warp = 0.5+0.5*cos(threadPhase);
    float crest = warp*warp*warp*warp;
    float facing = 0.40+0.24*sin(3.6*body.x+5.1*t)+0.10*sin(threadPhase*0.55);
    float silk = spBell((body.y-facing)*6.2)*spHaze(abs(body.x)*0.93);
    float filaments = silk*(2.8+30.0*crest)*skirtEnds;
    float bodyMist = (1.30*spHaze(r)+6.0*fold*(0.44+0.56*warp))*skirtEnds;
    float chest = 13.2*spHaze(length((p-vec3(0.020,0.077,0.015))/vec3(0.103,0.081,0.073)));
    float shoulder = 11.0*spHaze(length(vec3((p.x-0.019)/(0.182+0.010*breath),
                                              (y-0.117)/0.043,(p.z+0.003)/0.070)));
    float sleeve = spSleeve(p,-1.0,breath) + spSleeve(p,1.0,breath);
    // The folded front of the mantle crosses the clavicle diagonally. Two
    // narrow woven edges split and rejoin farther down the chest.
    float sashT = clamp((0.15-y)/0.235,0.0,1.0);
    float sashGate = max(0.0,sin(3.14159*sashT));
    float sashX = -0.116+0.203*sashT+0.017*sin(4.5*sashT);
    float sashZ = 0.045+0.031*sashGate;
    float seamU = (p.x-sashX)/0.021, seamV = (p.z-sashZ)/0.017;
    float lapel = 10.0*sashGate*spBell(seamV)*(spBell(seamU-0.45*sashGate)+0.55*spBell(1.6*(seamU+1.04)));
    // A separate trailing fold parts from the mantle at the waist. Near
    // the root it is broad and turns edge-on towards its free, wispy tip.
    float hemT = clamp((-0.042-y)/0.298,0.0,1.0);
    float hemGate = sin(3.14159*hemT);
    vec2 hem = vec2(0.070-0.104*hemT*hemT, -0.052+0.025*sin(4.0*hemT));
    hem.x += (0.015+0.022*uSurge-0.012*uPurity)*hemGate*sin(5.0*hemT-0.42*uClock);
    vec2 hemUV = (p.xz-hem)/vec2(0.030-0.017*hemT,0.022-0.012*hemT);
    float train = 9.0*spHaze(length(hemUV))*max(0.0,hemGate);

    float spark = 15.0*spHaze(length((p-vec3(0.032,0.088,0.059))/vec3(0.047,0.052,0.036)));
    float figure = face+neck+chest+shoulder;
    float cloth = bodyMist+sleeve+train+hood+filaments+lapel;
    float density = figure+cloth+spark;
    if (density < 0.012) return vec4(0.);

    // Directional side lighting reveals cloth thickness through the volume.
    // Emission also comes from lower-density interior particles, so the far
    // side of the cowl and the warm chest remain visible through the front.
    float key = clamp(0.55-0.83*p.x+0.64*p.y+1.4*p.z,0.0,1.0);
    float litFace = clamp(0.69-0.71*cranial.x+0.25*cranial.y+0.22*cranial.z,0.17,1.55);
    vec3 silver = mix(vec3(0.36,0.33,0.49),vec3(1.14,1.07,0.96),key);
    vec3 pearl = vec3(1.02,0.96,0.88)*litFace;
    vec3 textile = mix(vec3(0.12,0.12,0.27),vec3(0.65,0.62,0.84),key);
    vec3 ice = vec3(0.64,1.12,0.98);
    silver = mix(silver,ice*(0.47+0.50*key),uPurity);
    pearl = mix(pearl,vec3(0.92,1.16,1.04)*litFace,uPurity);
    textile = mix(textile,vec3(0.42,0.81,0.70)*(0.60+0.56*key),uPurity);
    vec3 warmth = mix(vec3(2.62,0.92,0.22),ice*1.75,uPurity);
    vec3 emission = face*pearl+(neck+chest+shoulder)*silver + cloth*textile;
    vec3 silkGlint = mix(vec3(0.67,0.66,0.85),vec3(0.65,0.86,0.72),uPurity);
    emission += silkGlint*(filaments+0.87*lapel+0.18*hood);
    emission += spark*warmth*(1.0+0.73*uSurge+0.33*uFailure+0.12*uPulse);
    emission += uSurge*(1.0-uPurity)*vec3(1.08,0.44,0.12)*(spark+0.75*hood+0.63*sleeve+0.38*filaments);
    return vec4(emission/density,density);
  }
`;
