varying vec2 point;
uniform vec2 size;
uniform float spinOffset;
uniform float phase;
uniform float warmth;
uniform float pulse;
uniform float mic;
const float TAU = 6.28318530718;

float soft(float v, float w) {
  float x=v/w;
  return 1./(1.+x*x);
}
float line(float dist,float width){
  float aa=.83/size.y;
  return 1.-smoothstep(max(0.,width-aa),width+aa,abs(dist));
}
void main() {
  vec2 p=(point-.5)*vec2(size.x/size.y,1.);
  float r=length(p);
  float theta=atan(p.y,p.x);
  float a=theta/TAU;
  vec3 col=mix(vec3(.12,.77,1.),vec3(1.,.69,.67),warmth);
  float mainR=.119+pulse*.0025+mic*.011;
  float d=r-mainR;
  float spin=theta+spinOffset;
  float spark=pow(.5+.5*cos(spin*2.-.54),16.);
  float gleam=pow(.5+.5*cos(spin*3.+1.2),26.);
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
  float polar=abs(fract((a+.25)*16.+.5)-.5)*TAU/16.;
  float major=smoothstep(.89,.99,.5+.5*cos(4.*theta));
  float radius=mix(.018,.031,major);
  float target=length(vec2(r*cos(polar)-.399,r*sin(polar)));
  float key=pow(.5+.5*cos(4.*theta+phase*TAU),16.);
  float brightness=.126+.105*major+.065*key;
  c+=vec3(.96,.88,1.)*brightness*(.2*soft(target,radius)+line(target-radius,.00076)+1.85*line(target,radius*.14));
  float inner=length(vec2(r*cos(polar)-.314,r*sin(polar)));
  c+=col*.095*(line(inner-.013,.0005)+1.6*line(inner,.0016));
  gl_FragColor=vec4(c,1.);
}
