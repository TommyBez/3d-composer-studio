in vec2 point;
out vec4 result;
uniform vec2 size;
uniform vec2 coarse;
uniform sampler2D clouds;
uniform float drift;
uniform float glint;
uniform vec2 facing;
uniform float warmth;
uniform float beat;
uniform float power;
uniform float bass;
uniform float pulse;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  q += dot(q, q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
float glow(float x, float width) {
  float a=x/width;
  return 1./(1.+a*a);
}
float stroke(float dist, float width) {
  return 1.-smoothstep(max(0.,width-.0007),width+.0006,abs(dist));
}
float dotField(vec2 p, float seed) {
  vec2 id=floor(p);
  float bright=hash(id*1.41+4.);
  // Most cells are empty.
  if(bright<=.62) return 0.;
  vec2 local=p-id-.12-.76*vec2(hash(id+seed),hash(id-seed));
  float life=.5+.5*sin(bright*80.+glint);
  return smoothstep(.62,1.,bright)*(.32+.68*life)*glow(length(local),.018);
}

void main(){
  vec2 p = (point-.5)*vec2(size.x/size.y,1.);
  float r=max(length(p),.0001);
  vec2 n=p/r;
  float t=drift;
  vec3 light=mix(vec3(.39,.91,1.),vec3(1.,.74,.65),warmth);
  vec3 bg=texture(clouds,(point*(coarse-1.)+.5)/coarse).rgb;
  float dust=dotField(p*29.+t*.42,9.)+dotField(p*56.-t*.71,3.);
  bg+=dust*.15;
  // Floor grid follows the bass, converging at the optical centre.
  float x=abs(p.x/p.y);
  if(p.y<0. && bass>0. && (x<.655 || r<.012)) {
    float lane=1.-smoothstep(.31,.655,x);
    float stripe=abs(fract(x*12.+.5)-.5);
    float grid=glow(stripe,.044)*.18;
    float alpha=lane*min(.89, (.42+grid+power*.22+pulse*.11));
    vec3 cyan=mix(vec3(.02,.48,1.),vec3(.025,.91,1.),.19+pulse*.27);
    bg=mix(bg,cyan,bass*alpha*smoothstep(.012,.29,r));
    bg+=bass*light*(.09*stroke((x-.545)*abs(p.y),.00044)+.054*stroke(p.x,.00036));
  }
  // The travelling rings share a perspective transform with the notes.
  float inv=1.04/r;
  float cycle=mod(inv+beat,2.);
  float nearRing=1.04/max(.04,inv-cycle);
  float farRing=1.04/(inv+2.-cycle);
  float delta=min(abs(r-nearRing),abs(r-farRing));
  float fade=smoothstep(.084,.153,r);
  // cos(3 * angle - glint), then its eighteenth power.
  float hot=.5+.5*dot(vec2(n.x*(4.*n.x*n.x-3.),n.y*(3.-4.*n.y*n.y)),facing);
  float hot2=hot*hot;
  float hot4=hot2*hot2;
  float hot8=hot4*hot4;
  float spec=hot8*hot8*hot2;
  float fire=.135+.081*power+.75*spec;
  float line=stroke(delta,.00077+r*.0024);
  float haze=.23*glow(delta,.003+r*.002)+.084*glow(delta,.017);
  bg+=fade*fire*light*(line*.84+haze);
  bg+=fade*spec*glow(delta,.0022)*vec3(.36,.43,.48);
  bg+=.14*light*stroke(r-.568,.00055);
  bg+=.11*light*stroke(r-.599,.00044);
  // A subtle silvering at the vanishing point keeps the far notes distinct.
  bg+=vec3(.11,.06,.095)*glow(r,.07);
  bg+=vec3(.46,.51,.51)*glow(r,.003);
  bg=mix(bg,vec3(.103,.057,.245),.34*(1.-power)*(1.-smoothstep(.056,.136,r)));
  bg+=(hash(gl_FragCoord.xy)-.5)*.021;
  result=vec4(bg,1.);
}
