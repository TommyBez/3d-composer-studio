varying vec2 point;
uniform vec2 size;
uniform float drift;
uniform float glint;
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
float noise(vec2 p){
  vec2 i=floor(p);
  vec2 f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
}
float glow(float x, float width) {
  float a=x/width;
  return 1./(1.+a*a);
}
float stroke(float dist, float width) {
  return 1.-smoothstep(max(0.,width-.0007),width+.0006,abs(dist));
}
float dotField(vec2 p, float seed) {
  vec2 u = p, id=floor(u);
  vec2 local=fract(u)-.12-.76*vec2(hash(id+seed),hash(id-seed));
  float bright=hash(id*1.41+4.);
  float life=.5+.5*sin(bright*80.+glint);
  return smoothstep(.62,1.,bright)*(.32+.68*life)*glow(length(local),.018);
}

vec3 cloudSky(vec2 p, float t) {
  vec2 uv=p*vec2(1.,.89);
  float veil=noise(uv*1.65+vec2(5.,t*.74));
  float shape=noise(uv*2.85+1.3*veil+vec2(t*.35,2.1));
  float wisps=noise(uv*5.+shape+vec2(-2.2,-t*.47));
  float color=.6*veil+.32*shape+.08*wisps;
  float blend=clamp(.41-uv.x*.42*cos(t*.85)+(color-.45)*1.18+.16*sin(t+uv.y*3.4),0.,1.);
  vec3 indigo=vec3(.228,.143,.61);
  vec3 blue=vec3(.286,.23,.893);
  vec3 purple=vec3(.566,.208,.836);
  vec3 orchid=vec3(.861,.227,.681);
  vec3 sunset=vec3(.994,.388,.573);
  vec3 sky=mix(indigo,blue,smoothstep(.15,.77,shape));
  sky=mix(sky,purple,smoothstep(.0,.68,blend));
  sky=mix(sky,orchid,smoothstep(.45,1.08,blend+.21*veil));
  sky=mix(sky,sunset,smoothstep(.65,1.27,blend+.27*shape)*.93);
  float coral = clamp(.33-.34*p.x+.55*color,0.,1.);
  sky=mix(sky,mix(vec3(.669,.167,.659),vec3(.987,.392,.436),coral),warmth*.78);
  vec2 drift=p+vec2(.21*sin(t*1.2),.08*cos(t*1.7));
  sky+=glow(length(drift),.28)*vec3(.125,.058,.12);
  sky+=vec3(.08,.063,.078)*(wisps-.41);
  sky+=vec3(.14,.08,.16)*(shape-.51);
  float d=length(vec2(p.x*.62,p.y));
  sky*=1.-.32*smoothstep(.31,.98,d);
  sky=mix(sky,vec3(.064,.037,.239),(.39-.25*power)*smoothstep(.16,.66,abs(p.y)));
  return sky;
}

void main(){
  vec2 p = (point-.5)*vec2(size.x/size.y,1.);
  float r=max(length(p),.0001);
  vec2 n=p/r;
  float t=drift;
  vec3 light=mix(vec3(.39,.91,1.),vec3(1.,.74,.65),warmth);
  vec3 bg=cloudSky(p,t);
  float dust=dotField(p*29.+t*.42,9.)+dotField(p*56.-t*.71,3.);
  bg+=dust*.15;
  // Floor grid follows the bass, converging at the optical centre.
  if(p.y<0.) {
    float x=abs(p.x/p.y);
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
  float hot=.5+.5*cos(3.*atan(p.y,p.x)-glint);
  float spec=pow(hot,18.);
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
  gl_FragColor=vec4(bg,1.);
}
