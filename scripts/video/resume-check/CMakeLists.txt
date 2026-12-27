add_executable(sd-resume-check main.cpp)
target_link_libraries(sd-resume-check PRIVATE stable-diffusion)
target_compile_features(sd-resume-check PRIVATE cxx_std_17)
