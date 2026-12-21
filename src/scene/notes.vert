varying vec3 N;
varying vec3 viewDir;
varying vec3 color;
varying vec3 worldPos;
void main(){
  vec4 v=modelViewMatrix*instanceMatrix*vec4(position,1.);
  mat3 m=mat3(instanceMatrix);
  vec3 norm=normal/vec3(dot(m[0],m[0]),dot(m[1],m[1]),dot(m[2],m[2]));
  N=normalize(normalMatrix*m*norm);
  viewDir=-v.xyz;
  color=instanceColor;
  worldPos=position;
  gl_Position=projectionMatrix*v;
}
