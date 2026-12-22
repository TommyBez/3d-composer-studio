in vec2 p;
out vec4 result;
uniform vec2 size;
uniform vec2 sparkTurn;
uniform vec2 gleamTurn;
uniform vec2 keyTurn;
uniform float phase;
uniform float warmth;
uniform float pulse;
uniform float mic;
const float TAU = 6.28318530718;

float pow16(float v) {
  v*=v;
  v*=v;
  v*=v;
  return v*v;
}
// Reflect the angles above a direction onto those below it.
vec2 fold(vec2 q, vec2 axis) {
  return q-2.*max(0.,dot(q,vec2(-axis.y,axis.x)))*vec2(-axis.y,axis.x);
}
float soft(float v, float w) {
  float x=v/w;
  return 1./(1.+x*x);
}
float line(float dist,float width){
  float aa=.83/size.y;
  return 1.-smoothstep(max(0.,width-aa),width+aa,abs(dist));
}
void main() {
  float r=length(p);
  float theta=atan(p.y,p.x);
  float a=theta/TAU;
  // Cosine and sine of the angle, of twice, three and four times the angle.
  vec2 n=p/max(r,.0001);
  vec2 n2=vec2(n.x*n.x-n.y*n.y,2.*n.x*n.y);
  vec2 n3=vec2(n.x*(4.*n.x*n.x-3.),n.y*(3.-4.*n.y*n.y));
  vec2 n4=vec2(n2.x*n2.x-n2.y*n2.y,2.*n2.x*n2.y);
  vec3 col=mix(vec3(.12,.77,1.),vec3(1.,.69,.67),warmth);
  float mainR=.119+pulse*.0025+mic*.011;
  float d=r-mainR;
  float spark=pow16(.5+.5*dot(n2,sparkTurn));
  float facet=.5+.5*dot(n3,gleamTurn);
  float facet2=facet*facet;
  float gleam=pow16(facet)*facet2*facet2*facet2*facet2*facet2;
  float arc=.32+.67*spark+.29*gleam;
  vec3 c=col*(line(d,.00096)*(.58+arc)+arc*(soft(d,.003)*.54+soft(d,.011)*.23+soft(d,.023)*.13));
  c+=vec3(1.)*spark*soft(d,.0018);
  c+=col*((.16+.56*gleam)*line(d+.011,.00074)+.2*line(d-.011,.00037));
  float outer=r-.159;
  c+=col*(line(outer,.0006)*.52+soft(outer,.004)*.116+.22*line(r-.203,.00059));
  float grid=abs(fract((a+.25)*16.+.5)-.5);
  float tick=line(grid*.061,.00063)*step(abs(outer),.0034);
  float clock=fract(a+.75+phase);
  float angle=min(clock,1.-clock);
  float playhead=length(vec2(angle,outer));
  c+=col*(tick*.68+soft(playhead,.003)*1.3+soft(playhead,.01)*.36);
  // Paired translucent circles mark the outside of each note lane.
  // The sixteen sectors are mirror images, so folding finds the nearest one.
  vec2 q=fold(fold(fold(abs(p),vec2(.70710678)),vec2(.92387953,.38268343)),vec2(.98078528,.19509032));
  float major=smoothstep(.89,.99,.5+.5*n4.x);
  float radius=mix(.018,.031,major);
  float target=length(q-vec2(.399,0.));
  float key=pow16(.5+.5*dot(n4,keyTurn));
  float brightness=.126+.105*major+.065*key;
  c+=vec3(.96,.88,1.)*brightness*(.2*soft(target,radius)+line(target-radius,.00076)+1.85*line(target,radius*.14));
  float inner=length(q-vec2(.314,0.));
  c+=col*.095*(line(inner-.013,.0005)+1.6*line(inner,.0016));
  result=vec4(c,1.);
}
