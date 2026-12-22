// The clouds have no detail finer than a sixth of the screen. They are drawn
// on a coarse grid whose outer samples lie exactly on the edge of the frame.
out vec4 result;
uniform vec2 size;
uniform vec2 coarse;
uniform float drift;
uniform float warmth;
uniform float power;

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
  vec2 point=(gl_FragCoord.xy-.5)/(coarse-1.);
  result=vec4(cloudSky((point-.5)*vec2(size.x/size.y,1.),drift),1.);
}
